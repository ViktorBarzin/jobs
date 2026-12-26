import { describe, expect, test } from "bun:test";
import { ApiError } from "@viktorbarzin/runtime";

import { createFixtureHttp } from "../fakes/fixture-http.server";
import { CDIO_WATCHES } from "./cdio-watches";
import {
	cdioConfig,
	notificationUrl,
	syncChangedetection,
} from "./changedetection-sync.server";

const BASE = "http://changedetection.fixture";
const LIST = `${BASE}/api/v1/watch?tag=job-hunter`;
const config = { baseUrl: BASE, apiKey: "cdio-key", webhookToken: "tok en/1" };

describe("adminSyncChangedetection", () => {
	test("jobs.sources: creates the watches missing from the job-hunter tag, each notifying the webhook", async () => {
		const http = createFixtureHttp({ stateDir: null });
		expect(await syncChangedetection(http, config)).toEqual({
			created: 7,
			existing: 1,
			updated: 2,
		});
		const calls = http.calls();
		expect(calls[0]).toMatchObject({ method: "GET", url: LIST });
		const posts = calls.filter((call) => call.method === "POST");
		expect(posts).toHaveLength(7);
		const first = JSON.parse(posts[0]?.body ?? "{}") as Record<string, unknown>;
		expect(first).toEqual({
			url: "https://careers.twosigma.com/careers/Professionals",
			title: "Two Sigma",
			tag: "job-hunter",
			time_between_check: { hours: 6 },
			time_between_check_use_default: false,
			notification_urls: [
				"json://jobs.jobs.svc.cluster.local:3000/api/webhooks/changedetection?-watch={{watch_uuid}}&+Authorization=Bearer%20tok%20en%2F1",
			],
			notification_title: "{{watch_title}}",
			notification_body: "{{diff_added}}",
			notification_format: "text",
		});
		const createdUrls = posts.map(
			(post) => (JSON.parse(post.body ?? "{}") as { url: string }).url,
		);
		expect(createdUrls).not.toContain("https://wise.jobs/");
		expect(createdUrls).not.toContain("https://www.revolut.com/careers");
		expect(createdUrls).not.toContain("https://x.ai/careers/open-roles");
	});

	test("jobs.sources: an existing watch still on the legacy jsons:// notification is rewritten to this app's webhook", async () => {
		const http = createFixtureHttp({ stateDir: null });
		const result = await syncChangedetection(http, config);
		expect(result.updated).toBe(2);
		const puts = http.calls().filter((call) => call.method === "PUT");
		expect(puts.map((call) => call.url)).toEqual([
			`${BASE}/api/v1/watch/0c1b2a39-4f5e-4d6c-8b7a-9e8d7c6b5a41`,
			`${BASE}/api/v1/watch/1d2c3b4a-5f6e-4d7c-8b9a-0e1d2c3b4a52`,
		]);
		expect(JSON.parse(puts[0]?.body ?? "{}")).toEqual({
			url: "https://wise.jobs/",
			notification_urls: [notificationUrl(config.webhookToken)],
			notification_title: "{{watch_title}}",
			notification_body: "{{diff_added}}",
			notification_format: "text",
		});
	});

	test("jobs.sources: idempotent, a second sync after every watch exists creates none", async () => {
		const all = Object.fromEntries(
			CDIO_WATCHES.map((watch, i) => [
				`uuid-${i}`,
				{ uuid: `uuid-${i}`, url: watch.url, title: watch.title },
			]),
		);
		const detail = (i: number) => ({
			body: JSON.stringify({
				uuid: `uuid-${i}`,
				notification_urls: [notificationUrl(config.webhookToken)],
			}),
			contentType: "application/json",
		});
		const http = createFixtureHttp({
			stateDir: null,
			entries: {
				[LIST]: { body: JSON.stringify(all), contentType: "application/json" },
				...Object.fromEntries(
					CDIO_WATCHES.map((_, i) => [
						`${BASE}/api/v1/watch/uuid-${i}`,
						detail(i),
					]),
				),
			},
		});
		expect(await syncChangedetection(http, config)).toEqual({
			created: 0,
			existing: 10,
			updated: 0,
		});
		expect(http.calls().filter((call) => call.method === "POST")).toHaveLength(
			0,
		);
	});

	test("jobs.sources: a refused list stops the sync before any create", async () => {
		const http = createFixtureHttp({
			stateDir: null,
			entries: { [LIST]: { status: 401, body: "bad api key" } },
		});
		const error = await syncChangedetection(http, config).catch(
			(e: unknown) => e,
		);
		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).message).toContain("401");
		expect(http.calls()).toHaveLength(1);
	});

	test("jobs.sources: missing settings answer 503 naming them", () => {
		const call = () =>
			cdioConfig({ baseUrl: BASE, apiKey: null, webhookToken: null });
		expect(call).toThrow(
			"changedetection is not configured: CDIO_API_KEY, CDIO_WEBHOOK_TOKEN unset",
		);
		expect(
			cdioConfig({ baseUrl: BASE, apiKey: "k", webhookToken: "t" }),
		).toEqual({ baseUrl: BASE, apiKey: "k", webhookToken: "t" });
		expect(notificationUrl("t")).toContain("&+Authorization=Bearer%20t");
	});
});
