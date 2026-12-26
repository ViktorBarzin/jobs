/**
 * `apikey.notice` (spec 003 plan step 1) on a real Postgres with the
 * fixture noreply mailer: exactly one mail from noreply@ naming the key,
 * its kind and expiry, never the key, sent with the Digest off; nothing for
 * a key whose User has no address or is gone.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";

import { createApiKeyInput } from "#/lib/api-keys";
import { createFixtureNoreply } from "../fakes/fixture-noreply.server";
import { testAdminUrl } from "../fakes/test-database.server";
import type { JobContext } from "../jobs/types";
import { createMailWorld, type MailWorld } from "../mail/testing.server";
import type { WorkerDeps } from "../seams";
import { createApiKey } from "./api-keys.server";
import { apiKeyNoticeMail, createApiKeyHandlers } from "./handlers.server";

let world: MailWorld;
let deps: WorkerDeps;
const noreply = createFixtureNoreply(null);
const NOW = new Date("2026-12-26T12:00:00.000Z");
const handlers = createApiKeyHandlers();
const job: JobContext = {
	jobId: "job-1",
	signal: new AbortController().signal,
};

beforeAll(async () => {
	if (!testAdminUrl) return;
	world = await createMailWorld("api_key_notice");
	deps = { ...world.deps, externals: { ...world.externals, noreply } };
});
afterAll(async () => {
	await world?.drop();
});

async function signedIn(sub: string, email: string, digestOn: boolean) {
	await world.db.execute(sql`
		insert into auth_user (id, name, email, email_verified, created_at, updated_at)
		values (${`u-${sub}`}, ${sub}, ${email}, true, now(), now())`);
	await world.db.execute(sql`
		insert into auth_account (id, account_id, provider_id, user_id, created_at, updated_at)
		values (${`a-${sub}`}, ${sub}, 'authentik', ${`u-${sub}`}, now(), now())`);
	await world.db.execute(sql`
		insert into profiles (user_sub, level, privacy_accepted_at, digest_enabled)
		values (${sub}, 'senior', now(), ${digestOn})`);
}

async function makeKey(sub: string, input: Record<string, unknown>) {
	const result = await createApiKey(
		world.db,
		{ jobs: world.deps.send, now: NOW },
		sub,
		createApiKeyInput.parse(input),
	);
	if (!result.ok) throw new Error("expected a key");
	return result;
}

describe.skipIf(!testAdminUrl)("apikey.notice", () => {
	test("apikey.creation-mail: one mail from noreply@ with the name, kind and expiry, never the key, with the Digest off", async () => {
		await signedIn("mailed", "mailed@example.com", false);
		const before = noreply.sent().length;
		const { key, apiKey } = await makeKey("mailed", {
			name: "Claude on my laptop",
			kind: "full",
		});
		await handlers["apikey.notice"]({ apiKeyId: apiKey.id }, deps, job);

		const mails = noreply.sent().slice(before);
		expect(mails).toHaveLength(1);
		const [mail] = mails;
		expect(mail?.to).toBe("mailed@example.com");
		expect(mail?.from).toBe("Jobs <noreply@viktorbarzin.me>");
		expect(mail?.subject).toContain("Claude on my laptop");
		expect(mail?.text).toContain("Kind: Full");
		expect(mail?.text).toContain("Expires: 26 March 2027");
		expect(JSON.stringify(mail)).not.toContain(key);
		expect(JSON.stringify(mail)).not.toContain(key.slice(9));
	});

	test("apikey.creation-mail: a Never key says Never; Read only says Read only", () => {
		const mail = apiKeyNoticeMail(
			"a@example.com",
			{ name: "ci", kind: "read", expiresAt: null },
			"https://jobs.example",
		);
		expect(mail.text).toContain("Kind: Read only");
		expect(mail.text).toContain("Expires: Never");
		expect(mail.text).toContain("https://jobs.example/settings/api-keys");
	});

	test("apikey.creation-mail: no address or a deleted key sends nothing", async () => {
		const before = noreply.sent().length;
		const { apiKey } = await makeKey("no-address", {
			name: "orphan",
			kind: "read",
		});
		await handlers["apikey.notice"]({ apiKeyId: apiKey.id }, deps, job);
		await handlers["apikey.notice"](
			{ apiKeyId: crypto.randomUUID() },
			deps,
			job,
		);
		expect(noreply.sent().length).toBe(before);
	});
});
