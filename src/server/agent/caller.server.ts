/**
 * Who calls the agent API (spec 003 plan "Caller", ADR-0004), shared by
 * `/api/v1` and `/api/mcp`:
 *
 *   Authorization: Bearer jobs_...  -> sha256 -> api_keys (valid) -> member_checks(sub)
 *                                      -> Caller { scope: kind, keyId }
 *   any other credential            -> appAuth (JWT, session, dev user)
 *                                      -> Caller { scope: full, keyId: null }
 *
 * then one rate upsert per request (rate-limit.server.ts), and per operation
 * the scope and Admin checks (`requireOperationAccess`).
 *
 * A Jobs key never reaches `appAuth`: its `resolveUser` reads any
 * Authorization header as a JWT and would refuse it (plan, Complexity
 * Tracking). The key path asks `appAuth.currentMembershipOrNull`, which
 * re-asks Authentik once the `member_checks` answer is over 15 minutes old,
 * as the web path does, so removal from the group or from Admin reaches keys
 * too. The re-check refreshes the owner's web sign-in tokens, so a key whose
 * owner has no live web sign-in is 401 "sign in on the web again" until
 * they do, never 403 "waiting for approval" (@viktorbarzin/auth 2.0).
 * It builds an AuthUser with `via: "token"` and that `admin`, so
 * `appAuth.requireAdmin` and `llmFor` work unchanged. Errors use the @viktorbarzin/runtime envelope and never echo
 * a header or the key (`api.no-key-in-logs`).
 */
import type { AppAuth, AuthUser } from "@viktorbarzin/auth";
import { getLogger, setLogContext } from "@viktorbarzin/log";
import {
	ApiError,
	createErrorResponder,
	errorResponse,
	validationMessage,
} from "@viktorbarzin/runtime";
import { and, eq, isNull, lt, or } from "drizzle-orm";
import { z } from "zod";

import type { ApiKeyKind } from "#/lib/api-keys";
import { appAuth } from "../auth.server";
import { apiKeys, memberChecks } from "../db/schema.server";
import { type Db, pool } from "../db.server";
import { externals } from "../externals/index.server";
import { subOf } from "../me.server";
import { hashApiKey, looksLikeApiKey } from "./api-key-format.server";
import { enforceRateLimit, RateLimitedError } from "./rate-limit.server";

/** What a caller may do: everything (`full`) or only read (`read`). */
export type Scope = ApiKeyKind;

export interface Caller {
	/** As `appAuth` gives it; `via: "token"` on the key path. */
	user: AuthUser;
	/** The key per-user rows are filed under (`subOf(user)`). */
	sub: string;
	/** The key's kind; `full` for JWT, session and dev callers. */
	scope: Scope;
	/** The API Key used; null for any other credential. */
	keyId: string | null;
}

/** The identity calls the caller path needs; `appAuth` in the app, a test instance in tests. */
export type CallerAuth = Pick<
	AppAuth<Record<never, never>>,
	"requireUser" | "requireAdmin" | "currentMembershipOrNull"
>;

export interface CallerDeps {
	db: Db;
	auth: CallerAuth;
	/** The request's time: expiry, `last_used_at` and the rate minute. */
	now: Date;
}

/** What an operation asks of its caller (operation.server.ts). */
export interface OperationAccess {
	scope: Scope;
	admin?: true;
}

/** `last_used_at` is written only when it is older than this. */
export const LAST_USED_RESOLUTION_MS = 60_000;

const log = getLogger("jobs.agent");

function invalidKey(): ApiError {
	return new ApiError(
		401,
		"invalid_api_key",
		"the API Key is unknown, expired or revoked",
	);
}

/** The bearer credential of the Authorization header, or null. */
function bearerOf(request: Request): string | null {
	const header = request.headers.get("authorization");
	if (!header) return null;
	const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
	return match?.[1] ?? null;
}

async function callerFromKey(
	key: string,
	{ db, auth, now }: CallerDeps,
): Promise<Caller> {
	const [row] = await db
		.select({ key: apiKeys, member: memberChecks })
		.from(apiKeys)
		.leftJoin(memberChecks, eq(memberChecks.sub, apiKeys.userSub))
		.where(eq(apiKeys.hash, hashApiKey(key)));
	if (!row) throw invalidKey();
	const { key: found, member } = row;
	if (found.revokedAt !== null) throw invalidKey();
	if (found.expiresAt !== null && found.expiresAt.getTime() <= now.getTime())
		throw invalidKey();
	// A deleted User has no member_checks row (and no keys left).
	if (!member) throw invalidKey();
	// The dev user (DEV_USER, sign-in off) has no Authentik to ask; its row
	// is written by recordDevMember.
	const membership =
		member.source === "dev"
			? { member: member.member, admin: member.admin }
			: await auth.currentMembershipOrNull(found.userSub, member.username);
	if (!membership)
		throw new ApiError(
			401,
			"unauthorized",
			"sign in to Jobs on the web again to keep this API Key working",
		);
	if (!membership.member)
		throw new ApiError(403, "access_pending", "waiting for approval");
	await db
		.update(apiKeys)
		.set({ lastUsedAt: now })
		.where(
			and(
				eq(apiKeys.id, found.id),
				or(
					isNull(apiKeys.lastUsedAt),
					lt(
						apiKeys.lastUsedAt,
						new Date(now.getTime() - LAST_USED_RESOLUTION_MS),
					),
				),
			),
		);
	const user: AuthUser = {
		sub: found.userSub,
		username: member.username,
		via: "token",
		member: membership.member,
		admin: membership.admin,
	};
	return { user, sub: found.userSub, scope: found.kind, keyId: found.id };
}

/**
 * The caller of an agent API request, or ApiError 401 (`invalid_api_key`
 * for a bad Jobs key, `unauthorized` for no or a bad other credential, or
 * for a key whose owner must sign in on the web again) or 403
 * `access_pending`. Only the Authorization header counts: a key in the
 * query string or body is never read.
 */
export async function resolveCaller(
	request: Request,
	deps: CallerDeps,
): Promise<Caller> {
	const bearer = bearerOf(request);
	const caller =
		bearer !== null && looksLikeApiKey(bearer)
			? await callerFromKey(bearer, deps)
			: await (async () => {
					const user = await deps.auth.requireUser(request);
					return {
						user,
						sub: subOf(user),
						scope: "full",
						keyId: null,
					} satisfies Caller;
				})();
	setLogContext({ enduserId: caller.sub });
	return caller;
}

/**
 * The scope and Admin checks for one operation: 403 `read_only_key` for a
 * write with a Read only key, then `appAuth.requireAdmin` (403 `forbidden`)
 * for an Admin operation.
 */
export async function requireOperationAccess(
	caller: Caller,
	op: OperationAccess,
	auth: CallerAuth = appAuth,
): Promise<void> {
	if (op.scope === "full" && caller.scope === "read")
		throw new ApiError(403, "read_only_key", "this API Key is Read only");
	if (op.admin) await auth.requireAdmin(caller.user);
}

const fallback = createErrorResponder({ logger: log });

/**
 * The error envelope `{ error: { code, message, details? } }`
 * (contracts/operations.md "Errors"): 429 with `Retry-After`, 400
 * `validation_error` with the zod issues' paths and messages (never the
 * input), ApiError as itself, anything else a logged 500.
 */
export function agentErrorResponse(err: unknown, request: Request): Response {
	if (err instanceof RateLimitedError)
		return errorResponse(err.status, err.code, err.message, {
			"retry-after": String(err.retryAfterSeconds),
		});
	if (err instanceof z.ZodError)
		return Response.json(
			{
				error: {
					code: "validation_error",
					message: validationMessage(err.issues),
					details: err.issues.map((issue) => ({
						path: issue.path.map(String),
						message: issue.message,
					})),
				},
			},
			{ status: 400 },
		);
	return fallback(err, request);
}

/**
 * Runs `fn` for the request's caller after its rate count, and maps every
 * error to the envelope. `deps` defaults to the app pool, `appAuth` and the
 * externals clock (the fixture clock in tests).
 */
export async function agentApi(
	request: Request,
	fn: (caller: Caller) => Promise<Response>,
	deps: Partial<CallerDeps> = {},
): Promise<Response> {
	try {
		const db = deps.db ?? pool.getDb();
		const resolved: CallerDeps = {
			db,
			auth: deps.auth ?? appAuth,
			now: deps.now ?? externals(db).clock.now(),
		};
		const caller = await resolveCaller(request, resolved);
		await enforceRateLimit(db, caller, resolved.now);
		return await fn(caller);
	} catch (err) {
		return agentErrorResponse(err, request);
	}
}
