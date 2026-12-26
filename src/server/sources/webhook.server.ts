/**
 * POST /api/webhooks/changedetection (contracts/api-routes.md). The caller
 * is changedetection.io, so the check is a shared bearer token compared in
 * constant time. The body is one of:
 * - Apprise `json://` `{ version, title, message, type }`, which is what
 *   changedetection really sends: `message` is the added diff
 *   (notification_body `{{diff_added}}`), `title` the watch title, and the
 *   URL comes from changedetection's API;
 * - JSON `{ url, title?, diff_added? }`;
 * - any plain text read as the added diff, with the watch's URL and title
 *   fetched from changedetection's API (research R7: a quote in a diff
 *   cannot break it).
 * The parsing into Roles happens in the `cdio.notification` job.
 */
import { createHash, timingSafeEqual } from "node:crypto";
import { errorResponse } from "@viktorbarzin/runtime";
import { z } from "zod";

import { pool } from "../db.server";
import {
	type ChangedetectionSettings,
	changedetectionSettings,
} from "../env.server";
import { externals } from "../externals/index.server";
import type { HttpGet } from "../externals/types";
import { type JobSender, webJobs } from "../jobs/send.server";

export const WEBHOOK_MAX_BYTES = 256 * 1024;

export interface WebhookDeps {
	settings: () => ChangedetectionSettings;
	http: () => HttpGet;
	jobs: JobSender;
}

const query = z.object({ watch: z.uuid() });

const jsonBody = z.object({
	uuid: z.string().max(100).optional(),
	url: z.url().max(2000).optional(),
	title: z.string().max(500).nullish(),
	diff_added: z.string().max(WEBHOOK_MAX_BYTES).nullish(),
	/** Apprise `json://`: the rendered notification_body, here `{{diff_added}}`. */
	message: z.string().max(WEBHOOK_MAX_BYTES).optional(),
});

const watchEntry = z.object({
	url: z.url().max(2000),
	title: z.string().max(500).nullish(),
});

function sameToken(given: string, expected: string): boolean {
	const a = createHash("sha256").update(given).digest();
	const b = createHash("sha256").update(expected).digest();
	return timingSafeEqual(a, b);
}

function authorised(request: Request, token: string | null): boolean {
	if (!token) return false;
	const header = request.headers.get("authorization") ?? "";
	const match = /^Bearer\s+(.+)$/i.exec(header.trim());
	return match?.[1] !== undefined && sameToken(match[1], token);
}

/** The watch's URL and title from changedetection's API; null when it has none. */
async function lookupWatch(
	deps: WebhookDeps,
	watch: string,
): Promise<{ url: string; title: string | null } | Response> {
	const { baseUrl, apiKey } = deps.settings();
	if (!baseUrl || !apiKey)
		return errorResponse(
			503,
			"not_configured",
			"notifications without a url need CDIO_BASE_URL and CDIO_API_KEY",
		);
	let response: Awaited<ReturnType<HttpGet["get"]>>;
	try {
		response = await deps.http().get(`${baseUrl}/api/v1/watch/${watch}`, {
			headers: { "x-api-key": apiKey },
		});
	} catch {
		return errorResponse(
			502,
			"watch_lookup_failed",
			"changedetection did not answer",
		);
	}
	if (response.status === 404)
		return errorResponse(
			400,
			"unknown_watch",
			"changedetection has no such watch",
		);
	if (response.status !== 200)
		return errorResponse(
			502,
			"watch_lookup_failed",
			`changedetection answered ${response.status}`,
		);
	const entry = watchEntry.safeParse(await response.json().catch(() => null));
	if (!entry.success)
		return errorResponse(502, "watch_lookup_failed", "the watch has no URL");
	return { url: entry.data.url, title: entry.data.title ?? null };
}

export function createCdioWebhook(deps: WebhookDeps) {
	return async (request: Request): Promise<Response> => {
		if (!authorised(request, deps.settings().webhookToken))
			return errorResponse(
				401,
				"unauthorized",
				"a valid bearer token is required",
			);
		const params = query.safeParse(
			Object.fromEntries(new URL(request.url).searchParams),
		);
		if (!params.success)
			return errorResponse(400, "bad_request", "query: watch must be a uuid");
		const { watch } = params.data;
		const declared = Number(request.headers.get("content-length") ?? "0");
		if (declared > WEBHOOK_MAX_BYTES)
			return errorResponse(413, "too_large", "the body is over 256 KiB");
		const bytes = new Uint8Array(await request.arrayBuffer());
		if (bytes.byteLength > WEBHOOK_MAX_BYTES)
			return errorResponse(413, "too_large", "the body is over 256 KiB");
		const text = new TextDecoder().decode(bytes);
		const type = (request.headers.get("content-type") ?? "").toLowerCase();

		let notification: { url: string; title: string | null; diffAdded: string };
		if (type.startsWith("application/json")) {
			let raw: unknown;
			try {
				raw = JSON.parse(text);
			} catch {
				return errorResponse(400, "bad_request", "body: invalid JSON");
			}
			const body = jsonBody.safeParse(raw);
			if (!body.success)
				return errorResponse(400, "bad_request", "body: invalid notification");
			const { url, title, diff_added, message } = body.data;
			if (url !== undefined) {
				notification = {
					url,
					title: title ?? null,
					diffAdded: diff_added ?? message ?? "",
				};
			} else if (message !== undefined) {
				const entry = await lookupWatch(deps, watch);
				if (entry instanceof Response) return entry;
				notification = {
					url: entry.url,
					title: title?.trim() || entry.title,
					diffAdded: message,
				};
			} else {
				return errorResponse(
					400,
					"bad_request",
					"body: url or message is required",
				);
			}
		} else if (type.startsWith("text/plain")) {
			const entry = await lookupWatch(deps, watch);
			if (entry instanceof Response) return entry;
			notification = { ...entry, diffAdded: text };
		} else {
			return errorResponse(
				400,
				"bad_request",
				"body: send application/json or text/plain",
			);
		}
		await deps.jobs.send("cdio.notification", { watch, ...notification });
		return Response.json({ status: "accepted" }, { status: 202 });
	};
}

export const handleCdioWebhook = createCdioWebhook({
	settings: changedetectionSettings,
	http: () => externals(pool.getDb()).http,
	jobs: webJobs,
});
