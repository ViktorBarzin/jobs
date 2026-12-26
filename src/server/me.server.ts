/**
 * Who the caller is, for every page (`getMe`, contracts/server-functions.md),
 * and the `sub` every per-user query filters on.
 */
import type { AuthUser } from "@viktorbarzin/auth";
import { and, count, eq, ne } from "drizzle-orm";

import { requireMember } from "./auth.server";
import {
	googleGrantLedger,
	llmKeys,
	mailboxes,
	profiles,
} from "./db/schema.server";
import type { Db, Tx } from "./db.server";
import { gmailConnect } from "./env.server";

/** Google's lifetime cap on Users of an unverified app (research R1). */
export const GOOGLE_USER_CAP = 100;

export interface Me {
	sub: string;
	username: string;
	isAdmin: boolean;
	privacyAccepted: boolean;
	/** The Profile has been filled in: a row with a level. */
	hasProfile: boolean;
	/** `house` for the Admin, `own` with an LLM Key, `none` otherwise (`llm.no-key-no-mail`). */
	llm: "house" | "own" | "none";
	/** Mailboxes that are not disconnected. */
	mailboxCount: number;
	/** GMAIL_CONNECT is on and fewer than 100 Google accounts ever granted. */
	gmailConnectOpen: boolean;
	gmailConnect: GmailConnectState;
}

/** The key per-user rows are filed under: the OIDC `sub`, or the dev user's name. */
export function subOf(user: Pick<AuthUser, "sub" | "username">): string {
	return user.sub ?? user.username;
}

/** The signed-in member and their `sub`, or a 401/403 ApiError. */
export async function requireUserSub(
	request: Request,
): Promise<{ user: AuthUser; sub: string }> {
	const user = await requireMember(request);
	return { user, sub: subOf(user) };
}

/** Whether Gmail connect is open, full (`mailbox.gmail-cap`) or switched off. */
export type GmailConnectState = "open" | "full" | "off";

export async function gmailConnectState(
	db: Db | Tx,
): Promise<GmailConnectState> {
	if (gmailConnect() === "off") return "off";
	const [row] = await db.select({ n: count() }).from(googleGrantLedger);
	return (row?.n ?? 0) < GOOGLE_USER_CAP ? "open" : "full";
}

export async function gmailConnectOpen(db: Db | Tx): Promise<boolean> {
	return (await gmailConnectState(db)) === "open";
}

/**
 * The Admin is `member_checks.admin`, which `requireMember` already read
 * into `user.admin` (the Project owner on Cloud, the dev user in dev).
 */
export async function loadMe(
	db: Db | Tx,
	user: Pick<AuthUser, "sub" | "username" | "admin">,
): Promise<Me> {
	const sub = subOf(user);
	const [profile] = await db
		.select({
			level: profiles.level,
			privacyAcceptedAt: profiles.privacyAcceptedAt,
		})
		.from(profiles)
		.where(eq(profiles.userSub, sub));
	const [key] = await db
		.select({ sub: llmKeys.userSub })
		.from(llmKeys)
		.where(eq(llmKeys.userSub, sub));
	const [boxes] = await db
		.select({ n: count() })
		.from(mailboxes)
		.where(
			and(eq(mailboxes.userSub, sub), ne(mailboxes.status, "disconnected")),
		);
	const gmail = await gmailConnectState(db);
	return {
		sub,
		username: user.username,
		isAdmin: user.admin,
		privacyAccepted: Boolean(profile?.privacyAcceptedAt),
		hasProfile: Boolean(profile?.level),
		llm: user.admin ? "house" : key ? "own" : "none",
		mailboxCount: boxes?.n ?? 0,
		gmailConnectOpen: gmail === "open",
		gmailConnect: gmail,
	};
}

/** Whether the User's mail may be read: an LLM Key, or the Admin (`llm.no-key-no-mail`). */
export async function hasLlm(
	db: Db | Tx,
	user: Pick<AuthUser, "sub" | "username" | "admin">,
): Promise<boolean> {
	if (user.admin) return true;
	const [key] = await db
		.select({ sub: llmKeys.userSub })
		.from(llmKeys)
		.where(eq(llmKeys.userSub, subOf(user)));
	return Boolean(key);
}
