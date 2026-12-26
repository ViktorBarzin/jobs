/**
 * jobs.sources: POST /api/webhooks/changedetection (contracts/api-routes.md):
 * the bearer token, both body kinds, the size limit, and the job it sends.
 */
import { describe, expect, test } from "bun:test";

import type { ChangedetectionSettings } from "../env.server";
import { createFixtureHttp } from "../fakes/fixture-http.server";
import type { JobSender } from "../jobs/send.server";
import { createCdioWebhook, WEBHOOK_MAX_BYTES } from "./webhook.server";

const WATCH = "0b7a0c4e-58c1-4d1e-9c07-2f1f4f4b8a10";
const URL_BASE = "http://jobs.test/api/webhooks/changedetection";
const SETTINGS: ChangedetectionSettings = {
	baseUrl: "http://changedetection.test",
	apiKey: "cdio-key",
	webhookToken: "s3cret-token",
};

function harness(settings: ChangedetectionSettings = SETTINGS) {
	const sent: { name: string; data: unknown }[] = [];
	const jobs: JobSender = {
		async send(name, data) {
			sent.push({ name, data });
			return "job-1";
		},
	};
	const http = createFixtureHttp({
		stateDir: null,
		entries: {
			[`http://changedetection.test/api/v1/watch/${WATCH}`]: {
				body: JSON.stringify({ url: "https://wise.jobs/", title: "Wise" }),
				contentType: "application/json",
			},
		},
	});
	const handle = createCdioWebhook({
		settings: () => settings,
		http: () => http,
		jobs,
	});
	return { handle, sent, http };
}

function post(
	body: string,
	headers: Record<string, string>,
	query = `?watch=${WATCH}`,
): Request {
	return new Request(`${URL_BASE}${query}`, { method: "POST", body, headers });
}

const auth = { authorization: "Bearer s3cret-token" };

describe("jobs.sources: changedetection webhook", () => {
	test("jobs.sources: a missing or wrong token, or no token configured, is 401", async () => {
		const { handle, sent } = harness();
		const json = { "content-type": "application/json" };
		expect((await handle(post("{}", json))).status).toBe(401);
		expect(
			(await handle(post("{}", { ...json, authorization: "Bearer wrong" })))
				.status,
		).toBe(401);
		const unset = harness({ ...SETTINGS, webhookToken: null });
		expect((await unset.handle(post("{}", { ...json, ...auth }))).status).toBe(
			401,
		);
		const body = (await (await handle(post("{}", json))).json()) as {
			error: { code: string };
		};
		expect(body.error.code).toBe("unauthorized");
		expect(sent).toEqual([]);
	});

	test("jobs.sources: a JSON notification is accepted and queued", async () => {
		const { handle, sent } = harness();
		const res = await handle(
			post(
				JSON.stringify({
					uuid: WATCH,
					url: "https://careers.anthropic.com/roles",
					title: "Anthropic",
					diff_added: "Staff Software Engineer\n",
				}),
				{ ...auth, "content-type": "application/json" },
			),
		);
		expect(res.status).toBe(202);
		expect(await res.json()).toEqual({ status: "accepted" });
		expect(sent).toEqual([
			{
				name: "cdio.notification",
				data: {
					watch: WATCH,
					url: "https://careers.anthropic.com/roles",
					title: "Anthropic",
					diffAdded: "Staff Software Engineer\n",
				},
			},
		]);
	});

	test("jobs.sources: an Apprise json:// notification is queued with the watch's url", async () => {
		const { handle, sent, http } = harness();
		const res = await handle(
			post(
				JSON.stringify({
					version: "1.0",
					title: "Wise careers",
					message: 'Senior "Platform" Engineer\n',
					type: "info",
				}),
				{ ...auth, "content-type": "application/json" },
			),
		);
		expect(res.status).toBe(202);
		expect(sent).toEqual([
			{
				name: "cdio.notification",
				data: {
					watch: WATCH,
					url: "https://wise.jobs/",
					title: "Wise careers",
					diffAdded: 'Senior "Platform" Engineer\n',
				},
			},
		]);
		expect(http.calls()).toHaveLength(1);
	});

	test("jobs.sources: an Apprise notification with an empty title takes the watch title", async () => {
		const { handle, sent } = harness();
		const res = await handle(
			post(
				JSON.stringify({ version: "1.0", title: "", message: "Staff SRE\n" }),
				{ ...auth, "content-type": "application/json" },
			),
		);
		expect(res.status).toBe(202);
		expect(sent[0]?.data).toEqual({
			watch: WATCH,
			url: "https://wise.jobs/",
			title: "Wise",
			diffAdded: "Staff SRE\n",
		});
	});

	test("jobs.sources: a plain-text body is the diff; the watch gives url and title", async () => {
		const { handle, sent, http } = harness();
		const res = await handle(
			post('Senior "Platform" Engineer\n', {
				...auth,
				"content-type": "text/plain; charset=utf-8",
			}),
		);
		expect(res.status).toBe(202);
		expect(sent[0]?.data).toEqual({
			watch: WATCH,
			url: "https://wise.jobs/",
			title: "Wise",
			diffAdded: 'Senior "Platform" Engineer\n',
		});
		expect(http.calls()).toHaveLength(1);
	});

	test("jobs.sources: a broken body, a bad watch id or another type is 400", async () => {
		const { handle, sent } = harness();
		const json = { ...auth, "content-type": "application/json" };
		expect(
			(await handle(post('{"url": "x", "diff_added": "a"b"}', json))).status,
		).toBe(400);
		expect((await handle(post("{}", json))).status).toBe(400);
		expect((await handle(post("{}", json, "?watch=nope"))).status).toBe(400);
		expect(
			(
				await handle(
					post("<x/>", { ...auth, "content-type": "application/xml" }),
				)
			).status,
		).toBe(400);
		expect(sent).toEqual([]);
	});

	test("jobs.sources: a body over 256 KiB is refused", async () => {
		const { handle } = harness();
		const res = await handle(
			post("a".repeat(WEBHOOK_MAX_BYTES + 1), {
				...auth,
				"content-type": "text/plain",
			}),
		);
		expect(res.status).toBe(413);
	});
});
