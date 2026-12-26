/**
 * `adminSyncChangedetection` (jobs.sources): lists the changedetection.io
 * watches tagged `job-hunter` and creates the missing ones from the watch
 * list, each notifying `/api/webhooks/changedetection` (contracts/api-routes.md).
 * Idempotent: a watch whose URL is already there is not created again. Its
 * notification is read back, and a watch that does not notify this app (the
 * legacy `jsons://` URL from job-hunter) is rewritten with a PUT.
 *
 * Budget rule: one attempt per request, and the sync stops at the first
 * answer that is not a success.
 */
import { ApiError } from "@viktorbarzin/runtime";
import { z } from "zod";

import type { ChangedetectionSettings } from "../env.server";
import type { HttpGet, HttpResponse } from "../externals/types";
import { CDIO_TAG, CDIO_WATCHES, type CdioWatch } from "./cdio-watches";

/** Where Jobs is reached from the changedetection namespace. */
const WEBHOOK_HOST = "jobs.jobs.svc.cluster.local:3000";

export interface CdioConfig {
	baseUrl: string;
	apiKey: string;
	webhookToken: string;
}

export interface SyncResult {
	created: number;
	/** Existing watches that already notify this app. */
	existing: number;
	/** Existing watches whose notification was rewritten to this app's webhook. */
	updated: number;
}

/** The settings the sync needs, or a 503 naming what is missing. */
export function cdioConfig(settings: ChangedetectionSettings): CdioConfig {
	const { baseUrl, apiKey, webhookToken } = settings;
	if (baseUrl && apiKey && webhookToken)
		return { baseUrl, apiKey, webhookToken };
	const missing = [
		baseUrl ? null : "CDIO_BASE_URL",
		apiKey ? null : "CDIO_API_KEY",
		webhookToken ? null : "CDIO_WEBHOOK_TOKEN",
	].filter((name) => name !== null);
	throw new ApiError(
		503,
		"not_configured",
		`changedetection is not configured: ${missing.join(", ")} unset`,
	);
}

/**
 * The apprise URL each watch notifies: `json://` to the in-cluster `http`
 * Service (legacy used `jsons://`, which is HTTPS), the watch uuid as a
 * query parameter (`-name=value`: Apprise passes only `-`-prefixed
 * parameters on to the target, without the `-`), and the bearer token as a
 * header (`+Name=value`).
 */
export function notificationUrl(webhookToken: string): string {
	return `json://${WEBHOOK_HOST}/api/webhooks/changedetection?-watch={{watch_uuid}}&+Authorization=Bearer%20${encodeURIComponent(webhookToken)}`;
}

const watchList = z.record(
	z.string(),
	z.looseObject({ url: z.string().optional() }),
);

const watchDetail = z.looseObject({
	notification_urls: z.array(z.string()).optional(),
});

async function expectOk(
	response: HttpResponse,
	what: string,
): Promise<HttpResponse> {
	if (response.status >= 200 && response.status < 300) return response;
	const detail = (await response.text()).slice(0, 200);
	throw new ApiError(
		502,
		"upstream_error",
		`changedetection answered ${response.status} to ${what}${detail ? `: ${detail}` : ""}`,
	);
}

export async function syncChangedetection(
	http: HttpGet,
	config: CdioConfig,
	watches: readonly CdioWatch[] = CDIO_WATCHES,
): Promise<SyncResult> {
	const headers = { "x-api-key": config.apiKey, accept: "application/json" };
	const listed = await expectOk(
		await http.get(
			`${config.baseUrl}/api/v1/watch?tag=${encodeURIComponent(CDIO_TAG)}`,
			{ headers },
		),
		"the watch list",
	);
	const parsed = watchList.safeParse(await listed.json());
	if (!parsed.success)
		throw new ApiError(
			502,
			"upstream_error",
			"changedetection's watch list is not the expected shape",
		);
	const present = new Map(
		Object.entries(parsed.data).flatMap(([uuid, watch]) =>
			watch.url ? [[watch.url, uuid] as const] : [],
		),
	);
	const wanted = notificationUrl(config.webhookToken);

	const notification = {
		notification_urls: [wanted],
		notification_title: "{{watch_title}}",
		notification_body: "{{diff_added}}",
		notification_format: "text",
	};

	let created = 0;
	let existing = 0;
	let updated = 0;
	const createdUrls = new Set<string>();
	for (const watch of watches) {
		if (createdUrls.has(watch.url)) {
			existing += 1;
			continue;
		}
		const uuid = present.get(watch.url);
		if (uuid !== undefined) {
			const read = await expectOk(
				await http.get(
					`${config.baseUrl}/api/v1/watch/${encodeURIComponent(uuid)}`,
					{ headers },
				),
				`reading ${watch.title}`,
			);
			const detail = watchDetail.safeParse(await read.json());
			if (!detail.success)
				throw new ApiError(
					502,
					"upstream_error",
					`changedetection's watch ${watch.title} is not the expected shape`,
				);
			const urls = detail.data.notification_urls ?? [];
			if (urls.length === 1 && urls[0] === wanted) {
				existing += 1;
				continue;
			}
			await expectOk(
				await http.put(
					`${config.baseUrl}/api/v1/watch/${encodeURIComponent(uuid)}`,
					JSON.stringify({ url: watch.url, ...notification }),
					{ headers: { ...headers, "content-type": "application/json" } },
				),
				`updating ${watch.title}`,
			);
			updated += 1;
			continue;
		}
		await expectOk(
			await http.post(
				`${config.baseUrl}/api/v1/watch`,
				JSON.stringify({
					url: watch.url,
					title: watch.title,
					tag: CDIO_TAG,
					time_between_check: { hours: 6 },
					time_between_check_use_default: false,
					...notification,
				}),
				{ headers: { ...headers, "content-type": "application/json" } },
			),
			`creating ${watch.title}`,
		);
		createdUrls.add(watch.url);
		created += 1;
	}
	return { created, existing, updated };
}
