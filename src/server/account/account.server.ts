/**
 * Account deletion (data-model.md "Account deletion", `account.delete`,
 * `account.delete-keeps-comp-points`, `mailbox.disconnect`):
 *
 * 1. Each Gmail refresh token is revoked once through Google. A failure is
 *    logged and the deletion goes on: the token is deleted next anyway.
 * 2. One transaction deletes every row filed under the User's `sub`, their
 *    `member_checks` row and their `auth_user` (sessions and accounts
 *    cascade), and unlinks the companies they added. Comp Points keep
 *    `seen_by_users` and Market Buckets keep `user_count` (ADR-0003). Their
 *    Setup Interviews, API Keys and API rate counts go too (spec 002
 *    `account.delete`, spec 003 `apikey.deleted-with-account`).
 */
import { getLogger } from "@viktorbarzin/log";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";

import { subBucket } from "../agent/rate-limit.server";
import { decryptSecret } from "../crypto.server";
import {
	accessRequests,
	apiKeys,
	apiRateCounts,
	authAccount,
	authUser,
	companies,
	companyResearch,
	compPointSightings,
	digestSends,
	drafts,
	llmKeys,
	llmUsage,
	mailboxes,
	memberChecks,
	oauthStates,
	profiles,
	recruiterThreads,
	setupInterviews,
} from "../db/schema.server";
import type { Db } from "../db.server";
import type { GoogleApi } from "../externals/types";

const log = getLogger("jobs.account");

export interface DeleteAccountResult {
	/** Gmail refresh tokens Google accepted the revoke for. */
	revoked: number;
	/** Gmail refresh tokens whose revoke failed (logged, deletion went on). */
	revokeFailed: number;
}

export async function deleteAccountData(
	db: Db,
	google: GoogleApi,
	sub: string,
): Promise<DeleteAccountResult> {
	const result: DeleteAccountResult = { revoked: 0, revokeFailed: 0 };
	const gmail = await db
		.select({ id: mailboxes.id, secret: mailboxes.secret })
		.from(mailboxes)
		.where(
			and(
				eq(mailboxes.userSub, sub),
				eq(mailboxes.kind, "gmail"),
				isNotNull(mailboxes.secret),
			),
		);
	for (const mailbox of gmail) {
		if (!mailbox.secret) continue;
		try {
			const token = await decryptSecret(
				{
					table: "mailboxes",
					column: "secret",
					rowId: mailbox.id,
					userSub: sub,
				},
				mailbox.secret,
			);
			await google.revoke(token);
			result.revoked += 1;
		} catch (err) {
			result.revokeFailed += 1;
			log.warn("account deletion: Google revoke failed", {
				mailbox_id: mailbox.id,
				error: err instanceof Error ? err.message : String(err),
			});
		}
	}

	await db.transaction(async (tx) => {
		await tx
			.delete(compPointSightings)
			.where(eq(compPointSightings.userSub, sub));
		// Explicit, though mailboxes cascade to threads, messages and Drafts.
		await tx.delete(drafts).where(eq(drafts.userSub, sub));
		await tx.delete(recruiterThreads).where(eq(recruiterThreads.userSub, sub));
		await tx.delete(mailboxes).where(eq(mailboxes.userSub, sub));
		await tx.delete(companyResearch).where(eq(companyResearch.userSub, sub));
		await tx.delete(llmKeys).where(eq(llmKeys.userSub, sub));
		await tx.delete(llmUsage).where(eq(llmUsage.userSub, sub));
		await tx.delete(digestSends).where(eq(digestSends.userSub, sub));
		await tx.delete(oauthStates).where(eq(oauthStates.userSub, sub));
		await tx.delete(setupInterviews).where(eq(setupInterviews.userSub, sub));
		// Rate buckets are `sub:<sub>` and `key:<id>` (rate-limit.server.ts).
		const keyBuckets = tx
			.select({ bucket: sql<string>`'key:' || ${apiKeys.id}::text` })
			.from(apiKeys)
			.where(eq(apiKeys.userSub, sub));
		await tx
			.delete(apiRateCounts)
			.where(
				or(
					eq(apiRateCounts.bucket, subBucket(sub)),
					inArray(apiRateCounts.bucket, keyBuckets),
				),
			);
		await tx.delete(apiKeys).where(eq(apiKeys.userSub, sub));
		await tx.delete(profiles).where(eq(profiles.userSub, sub));
		await tx
			.update(companies)
			.set({ addedBySub: null })
			.where(eq(companies.addedBySub, sub));
		await tx.delete(memberChecks).where(eq(memberChecks.sub, sub));
		await tx.delete(accessRequests).where(eq(accessRequests.sub, sub));
		const users = tx
			.select({ id: authAccount.userId })
			.from(authAccount)
			.where(eq(authAccount.accountId, sub));
		await tx.delete(authUser).where(inArray(authUser.id, users));
	});
	log.info("account deleted", {
		revoked: result.revoked,
		revoke_failed: result.revokeFailed,
	});
	return result;
}
