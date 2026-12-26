/**
 * The daily Digest (US5): `digest.run` fans out one `digest.send` per User
 * with the Digest on; `digest.send` inserts `digest_sends (user_sub, day)`
 * first, so a second run the same day stops on the conflict
 * (`digest.daily`), lists the Drafts waiting for Approval, up to 10 new
 * matching Roles, the Auto Probes sent since the last Digest (spec 002
 * `digest.lists-auto-probes`) and mailboxes newly in error, deletes the row
 * and stops when the Drafts, Roles and Auto Probes are all empty
 * (`digest.skip-empty`), and otherwise sends one mail from noreply@
 * (`digest.sender`). The mail holds no Floor and no pay figure
 * (`profile.floor-private`).
 */
import { getLogger } from "@viktorbarzin/log";
import {
	and,
	asc,
	desc,
	eq,
	gt,
	inArray,
	isNotNull,
	isNull,
	lt,
} from "drizzle-orm";

import { levelName } from "#/lib/levels";
import { mailboxKeys } from "#/lib/query-keys";
import {
	authAccount,
	authUser,
	type DraftKind,
	digestSends,
	drafts,
	mailboxes,
	profiles,
	recruiterThreads,
} from "../db/schema.server";
import type { Db } from "../db.server";
import type { NoreplyMail, NoreplyMailer } from "../externals/types";
import type { JobSender } from "../jobs/send.server";
import { publishToUser } from "../publish.server";
import type { RoleDigestItem, RolesSeam } from "../seams";

const log = getLogger("jobs.digest");

export const DIGEST_ROLE_LIMIT = 10;
const DAY_MS = 24 * 60 * 60 * 1000;

/** The Digest's day: the date in Europe/London, YYYY-MM-DD. */
export function digestDay(now: Date): string {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: "Europe/London",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
}

/** `digest.run`: one `digest.send` per User with the Digest on. Returns how many were sent. */
export async function fanOutDigest(
	db: Db,
	send: JobSender,
	now: Date,
): Promise<number> {
	const day = digestDay(now);
	const users = await db
		.select({ sub: profiles.userSub })
		.from(profiles)
		.where(
			and(
				eq(profiles.digestEnabled, true),
				isNotNull(profiles.privacyAcceptedAt),
			),
		)
		.orderBy(asc(profiles.userSub));
	for (const user of users)
		await send.send("digest.send", { userSub: user.sub, day });
	return users.length;
}

export interface DigestDraftItem {
	threadId: string;
	kind: DraftKind;
	state: "waiting" | "failed";
	recruiterName: string;
	company: string | null;
	role: string | null;
	subject: string;
}

export interface DigestMailboxItem {
	id: string;
	address: string;
	detail: string | null;
}

/** An Auto Probe Jobs sent in the User's name. */
export interface DigestAutoProbeItem {
	threadId: string;
	company: string | null;
	roleTitle: string | null;
	sentAt: Date;
}

export interface DigestContent {
	drafts: DigestDraftItem[];
	roles: RoleDigestItem[];
	/** Sent since the last Digest, oldest first. */
	autoProbes: DigestAutoProbeItem[];
	mailboxes: DigestMailboxItem[];
}

export interface SendDigestDeps {
	db: Db;
	roles: RolesSeam;
	noreply: NoreplyMailer;
	now: Date;
	/** The app's public base URL, for the links; no trailing slash. */
	baseUrl: string;
}

export type DigestOutcome =
	| "sent"
	| "off"
	| "no_address"
	| "already_sent"
	| "empty";

/** `digest.send` for one User and day. */
export async function sendDigest(
	deps: SendDigestDeps,
	userSub: string,
	day: string,
): Promise<DigestOutcome> {
	const { db } = deps;
	const [profile] = await db
		.select({ on: profiles.digestEnabled, timeZone: profiles.timeZone })
		.from(profiles)
		.where(eq(profiles.userSub, userSub));
	// Checked again here: the User may have switched it off since the fan-out.
	if (!profile?.on) return "off";
	const to = await recipient(db, userSub);
	if (!to) {
		log.warn("digest skipped: no address", { user_sub: userSub });
		return "no_address";
	}
	const [claimed] = await db
		.insert(digestSends)
		.values({ userSub, day })
		.onConflictDoNothing()
		.returning({ day: digestSends.day });
	if (!claimed) return "already_sent";

	const since = await lastDigestAt(db, userSub, day, deps.now);
	const content: DigestContent = {
		drafts: await openDrafts(db, userSub),
		roles: await deps.roles.newMatchingRoles(
			db,
			userSub,
			since,
			DIGEST_ROLE_LIMIT,
		),
		autoProbes: await sentAutoProbes(db, userSub, since),
		mailboxes: await newlyBrokenMailboxes(db, userSub),
	};
	content.roles = content.roles.slice(0, DIGEST_ROLE_LIMIT);
	if (
		content.drafts.length === 0 &&
		content.roles.length === 0 &&
		content.autoProbes.length === 0
	) {
		await db
			.delete(digestSends)
			.where(and(eq(digestSends.userSub, userSub), eq(digestSends.day, day)));
		return "empty";
	}

	try {
		await deps.noreply.send(
			digestMail(to, content, deps.baseUrl, profile.timeZone),
		);
	} catch (err) {
		// The row stays: one attempt a day, never a second mail (`digest.daily`).
		await db
			.update(digestSends)
			.set({
				error: (err instanceof Error ? err.message : String(err)).slice(
					0,
					2000,
				),
			})
			.where(and(eq(digestSends.userSub, userSub), eq(digestSends.day, day)));
		throw err;
	}
	await db.transaction(async (tx) => {
		await tx
			.update(digestSends)
			.set({
				sentAt: deps.now,
				draftCount: content.drafts.length,
				roleCount: content.roles.length,
			})
			.where(and(eq(digestSends.userSub, userSub), eq(digestSends.day, day)));
		if (content.mailboxes.length > 0) {
			await tx
				.update(mailboxes)
				.set({ disconnectNotedAt: deps.now })
				.where(
					and(
						eq(mailboxes.userSub, userSub),
						inArray(
							mailboxes.id,
							content.mailboxes.map((m) => m.id),
						),
					),
				);
			await publishToUser(tx, userSub, [mailboxKeys.all]);
		}
	});
	return "sent";
}

/** The User's sign-in address (auth_user through auth_account). */
async function recipient(db: Db, userSub: string): Promise<string | null> {
	const [row] = await db
		.select({ email: authUser.email })
		.from(authAccount)
		.innerJoin(authUser, eq(authUser.id, authAccount.userId))
		.where(eq(authAccount.accountId, userSub))
		.limit(1);
	return row?.email.includes("@") ? row.email : null;
}

/** When the last Digest went out; a day ago for a User's first. */
async function lastDigestAt(
	db: Db,
	userSub: string,
	day: string,
	now: Date,
): Promise<Date> {
	const [last] = await db
		.select({ sentAt: digestSends.sentAt })
		.from(digestSends)
		.where(
			and(
				eq(digestSends.userSub, userSub),
				lt(digestSends.day, day),
				isNotNull(digestSends.sentAt),
			),
		)
		.orderBy(desc(digestSends.day))
		.limit(1);
	return last?.sentAt ?? new Date(now.getTime() - DAY_MS);
}

async function openDrafts(db: Db, userSub: string): Promise<DigestDraftItem[]> {
	const rows = await db
		.select({
			threadId: drafts.threadId,
			kind: drafts.kind,
			state: drafts.state,
			recruiterName: recruiterThreads.recruiterName,
			company: recruiterThreads.companyName,
			role: recruiterThreads.roleTitle,
			subject: recruiterThreads.subject,
		})
		.from(drafts)
		.innerJoin(recruiterThreads, eq(recruiterThreads.id, drafts.threadId))
		.where(
			and(
				eq(drafts.userSub, userSub),
				eq(recruiterThreads.userSub, userSub),
				inArray(drafts.state, ["waiting", "failed"]),
			),
		)
		.orderBy(asc(drafts.createdAt));
	return rows.map((row) => ({
		...row,
		state: row.state === "failed" ? "failed" : "waiting",
	}));
}

/** Auto Probes sent after `since` (`digest.lists-auto-probes`). */
async function sentAutoProbes(
	db: Db,
	userSub: string,
	since: Date,
): Promise<DigestAutoProbeItem[]> {
	const rows = await db
		.select({
			threadId: drafts.threadId,
			company: recruiterThreads.companyName,
			roleTitle: recruiterThreads.roleTitle,
			sentAt: drafts.sentAt,
		})
		.from(drafts)
		.innerJoin(recruiterThreads, eq(recruiterThreads.id, drafts.threadId))
		.where(
			and(
				eq(drafts.userSub, userSub),
				eq(recruiterThreads.userSub, userSub),
				eq(drafts.sentBy, "auto_probe"),
				eq(drafts.state, "sent"),
				gt(drafts.sentAt, since),
			),
		)
		.orderBy(asc(drafts.sentAt));
	return rows.flatMap((row) =>
		row.sentAt ? [{ ...row, sentAt: row.sentAt }] : [],
	);
}

async function newlyBrokenMailboxes(
	db: Db,
	userSub: string,
): Promise<DigestMailboxItem[]> {
	return db
		.select({
			id: mailboxes.id,
			address: mailboxes.address,
			detail: mailboxes.statusDetail,
		})
		.from(mailboxes)
		.where(
			and(
				eq(mailboxes.userSub, userSub),
				eq(mailboxes.status, "error"),
				isNull(mailboxes.disconnectNotedAt),
			),
		)
		.orderBy(asc(mailboxes.address));
}

function plural(n: number, word: string): string {
	return `${n} ${word}${n === 1 ? "" : "s"}`;
}

const KIND_NAMES: Record<DraftKind, string> = {
	probe: "Probe Reply",
	follow_up: "Follow-up Reply",
	decline: "Decline",
};

/** "Tue 11:12" in the User's time zone. */
function sentAtLabel(at: Date, timeZone: string): string {
	return new Intl.DateTimeFormat("en-GB", {
		timeZone,
		weekday: "short",
		hour: "2-digit",
		minute: "2-digit",
		hourCycle: "h23",
	}).format(at);
}

/** The mail: plain text, links into the app, no Floor and no pay figure. */
export function digestMail(
	to: string,
	content: DigestContent,
	baseUrl: string,
	timeZone = "Europe/London",
): NoreplyMail {
	const parts: string[] = [];
	if (content.drafts.length > 0)
		parts.push(`${plural(content.drafts.length, "Draft")} waiting`);
	if (content.autoProbes.length > 0)
		parts.push(`${plural(content.autoProbes.length, "Auto Probe")} sent`);
	if (content.roles.length > 0)
		parts.push(plural(content.roles.length, "new Role"));
	const lines: string[] = ["Your Jobs Digest for today.", ""];

	if (content.drafts.length > 0) {
		lines.push("Drafts waiting for your Approval", "");
		for (const draft of content.drafts) {
			const kind = KIND_NAMES[draft.kind];
			const about = [draft.role, draft.company].filter(Boolean).join(" at ");
			const failed = draft.state === "failed" ? " (the last send failed)" : "";
			lines.push(
				`- ${kind} to ${draft.recruiterName}: ${about || draft.subject}${failed}`,
				`  ${baseUrl}/inbox/${draft.threadId}`,
			);
		}
		lines.push("");
	}

	if (content.autoProbes.length > 0) {
		lines.push("Auto Probes sent in your name", "");
		for (const probe of content.autoProbes) {
			const about =
				[probe.roleTitle, probe.company].filter(Boolean).join(" at ") ||
				"Recruiter Thread";
			lines.push(
				`- ${about}, ${sentAtLabel(probe.sentAt, timeZone)}`,
				`  ${baseUrl}/inbox/${probe.threadId}`,
			);
		}
		lines.push("");
	}

	if (content.roles.length > 0) {
		lines.push("New Roles that match your Profile", "");
		for (const role of content.roles) {
			const level = role.level ? `, ${levelName(role.level)}` : "";
			lines.push(
				`- ${role.title} at ${role.company}, ${role.location}${level}`,
				`  ${baseUrl}/roles?q=${encodeURIComponent(role.company)}`,
			);
		}
		lines.push("");
	}

	for (const mailbox of content.mailboxes) {
		const why = mailbox.detail ? ` (${mailbox.detail})` : "";
		lines.push(
			`Jobs can no longer read ${mailbox.address}${why}. Reconnect it in Settings:`,
			`  ${baseUrl}/settings/mailboxes`,
			"",
		);
	}

	lines.push(
		"You get this mail because the Digest is on. Switch it off in Settings:",
		`  ${baseUrl}/settings/profile`,
	);
	return {
		to,
		subject: `Jobs: ${parts.join(", ")}`,
		text: `${lines.join("\n")}\n`,
	};
}
