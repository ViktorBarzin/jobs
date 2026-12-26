/**
 * The Admin's operations (spec 003 contracts/operations.md,
 * `access.single-admin`). `admin: true` makes the caller check run
 * `appAuth.requireAdmin` first, so anyone else gets 403 `forbidden`, as in
 * the web. The inputs restate the web server functions' inline ones.
 */
import { ApiError } from "@viktorbarzin/runtime";
import { z } from "zod";

import {
	type AdminUsage,
	loadAdminUsage,
} from "../../../account/admin-usage.server";
import { changedetectionSettings } from "../../../env.server";
import { externals } from "../../../externals/index.server";
import {
	cdioConfig,
	type SyncResult,
	syncChangedetection,
} from "../../../legacy/changedetection-sync.server";
import {
	type RekeyResult,
	rekeyCredentials,
} from "../../../legacy/rekey.server";
import {
	type JobSourceView,
	listJobSources,
	queueForSource,
} from "../../../roles/admin-sources.server";
import { defineOperation } from "../../operation.server";
import {
	adminUsageAnswer,
	answerOf,
	jobSourceSlug,
	jobSourcesAnswer,
	okAnswer,
	rekeyAnswer,
	syncAnswer,
	wire,
} from "./answers.server";

export const adminUsageOperation = defineOperation({
	name: "admin_usage",
	method: "GET",
	path: "/admin/usage",
	scope: "read",
	admin: true,
	summary:
		"Counts for the last 7 or 30 days: Users, mailboxes, Google grants, LLM calls and Drafts. No content.",
	webFunction: "adminUsage",
	annotations: {},
	input: z.object({ days: z.union([z.literal(7), z.literal(30)]) }),
	output: answerOf<AdminUsage>()(adminUsageAnswer),
	run: (ctx, input) => loadAdminUsage(ctx.db, input.days, ctx.clock.now()),
});

export const adminJobSourcesOperation = defineOperation({
	name: "admin_job_sources",
	method: "GET",
	path: "/admin/sources",
	scope: "read",
	admin: true,
	summary: "Every Job Source with its last status and its last 8 runs.",
	webFunction: "adminJobSources",
	annotations: {},
	input: z.object({}),
	output: answerOf<JobSourceView[]>()(jobSourcesAnswer),
	run: async (ctx) => wire(await listJobSources(ctx.db)),
});

export const adminRunSourceOperation = defineOperation({
	name: "admin_run_source",
	method: "POST",
	path: "/admin/sources/{slug}/run",
	scope: "full",
	admin: true,
	summary:
		"Run a Job Source now; a run already queued is left as it is. 422 for a source with no schedule.",
	webFunction: "adminRunSource",
	annotations: {},
	input: z.object({ slug: jobSourceSlug }),
	output: okAnswer,
	run: async (ctx, input) => {
		const queue = queueForSource(input.slug);
		if (!queue)
			throw new ApiError(
				422,
				"not_runnable",
				`${input.slug} has no schedule to run`,
			);
		await ctx.jobs.send(queue, {});
		return { ok: true } as const;
	},
});

export const adminSyncChangedetectionOperation = defineOperation({
	name: "admin_sync_changedetection",
	method: "POST",
	path: "/admin/changedetection/sync",
	scope: "full",
	admin: true,
	summary:
		"Create the missing changedetection.io watches and point existing ones at Jobs.",
	webFunction: "adminSyncChangedetection",
	annotations: {},
	input: z.object({}),
	output: answerOf<SyncResult>()(syncAnswer),
	run: (ctx) =>
		syncChangedetection(
			externals(ctx.db).http,
			cdioConfig(changedetectionSettings()),
		),
});

export const adminRekeyCredentialsOperation = defineOperation({
	name: "admin_rekey_credentials",
	method: "POST",
	path: "/admin/rekey",
	scope: "full",
	admin: true,
	summary: "Re-encrypt every stored credential with the current key.",
	webFunction: "adminRekeyCredentials",
	annotations: {},
	input: z.object({}),
	output: answerOf<RekeyResult>()(rekeyAnswer),
	run: (ctx) => rekeyCredentials(ctx.db),
});

export const adminOperations = [
	adminUsageOperation,
	adminJobSourcesOperation,
	adminRunSourceOperation,
	adminSyncChangedetectionOperation,
	adminRekeyCredentialsOperation,
] as const;
