/**
 * The only module that reads process.env. It maps the platform's env
 * contract onto the package configs: the Terraform app module's
 * (infra modules/kubernetes/tanstack_app), or Cloud's when CLOUD_EDGE_SECRET
 * is set (cloud mode). Secrets may be given inline or as a `<NAME>_FILE` path.
 */
import { readFileSync } from "node:fs";
import type {
	AppAuthConfig,
	AuthDb,
	CloudAuthConfig,
} from "@viktorbarzin/auth";
import { parseMetricsPort } from "@viktorbarzin/metrics";
import {
	type ConnectionBudget,
	connectionBudgetFromEnv,
	type PgSettings,
	pgSettingsFromEnv,
} from "@viktorbarzin/pg";

import { app } from "#/app.config";

/**
 * Read through an alias: Vite rewrites the literal `process.env.NODE_ENV` to
 * "production" at build time, which would make the built server ignore the
 * runtime value. The image sets NODE_ENV=production; tests run the built
 * server with NODE_ENV=test.
 */
const runtimeEnv: Record<string, string | undefined> = process.env;

function env(name: string): string | null {
	const value = runtimeEnv[name];
	return value === undefined || value.trim() === "" ? null : value.trim();
}

/** `NAME`, or the trimmed contents of the file at `NAME_FILE`. */
function secret(name: string): string | null {
	const inline = env(name);
	if (inline !== null) return inline;
	const path = env(`${name}_FILE`);
	if (path === null) return null;
	const text = readFileSync(path, "utf8").trim();
	return text === "" ? null : text;
}

function list(name: string): string[] {
	return (env(name) ?? "")
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean);
}

export function isDevelopment(): boolean {
	return runtimeEnv.NODE_ENV === "development";
}

/**
 * Development or test, exactly. Anything else (unset, "staging", a typo) is
 * treated like production, so a stray DEV_USER cannot open the app.
 */
export function isDevOrTest(): boolean {
	return isDevelopment() || runtimeEnv.NODE_ENV === "test";
}

/** SIGNUP_MODE from the Terraform module (signup_mode); "request" when unset. */
function signupMode(): "request" | "open" {
	const mode = env("SIGNUP_MODE") ?? "request";
	if (mode === "request" || mode === "open") return mode;
	throw new Error(`SIGNUP_MODE must be "request" or "open" (got "${mode}")`);
}

export function databaseConfigured(): boolean {
	return env("DATABASE_URL") !== null;
}

/** DATABASE_URL and DATABASE_PASSWORD_FILE. */
export function pgSettings(): PgSettings {
	return pgSettingsFromEnv(runtimeEnv);
}

/**
 * The pod's Postgres connections: on Cloud a pool of
 * CLOUD_DATABASE_POOL_SIZE plus the realtime LISTEN connection (older
 * Clouds: half of CLOUD_DATABASE_CONNECTION_LIMIT), else the default pool
 * of 4 plus the LISTEN connection.
 */
export function connectionBudget(): ConnectionBudget {
	return connectionBudgetFromEnv(runtimeEnv);
}

/** Realtime (LISTEN + SSE) is on unless the connection budget is 1. Off: the UI refetches. */
export function realtimeEnabled(): boolean {
	return connectionBudget().realtime;
}

export interface BucketSettings {
	/** S3_ENDPOINT: the S3 API inside the cluster, path-style. */
	endpoint: string;
	/** S3_REGION: the region the store signs with (Garage: `garage`). */
	region: string;
	/** S3_BUCKET, or CLOUD_S3_BUCKET_<NAME> for a named Bucket. */
	bucket: string;
	accessKeyId: string;
	secretAccessKey: string;
}

/**
 * A Bucket's S3 settings, or null when the App has none (S3_BUCKET
 * unset). With a name, the Bucket of that Service: Cloud sets
 * CLOUD_S3_BUCKET_<NAME>, CLOUD_S3_ACCESS_KEY_ID_<NAME> and
 * CLOUD_S3_SECRET_ACCESS_KEY_<NAME> for each Bucket the App connects to
 * (<NAME> upper-cased, dashes as underscores), and S3_* for the first one.
 */
export function bucketSettings(name?: string): BucketSettings | null {
	const suffix =
		name === undefined ? "" : `_${name.toUpperCase().replaceAll("-", "_")}`;
	const names =
		name === undefined
			? {
					bucket: "S3_BUCKET",
					accessKeyId: "S3_ACCESS_KEY_ID",
					secretAccessKey: "S3_SECRET_ACCESS_KEY",
				}
			: {
					bucket: `CLOUD_S3_BUCKET${suffix}`,
					accessKeyId: `CLOUD_S3_ACCESS_KEY_ID${suffix}`,
					secretAccessKey: `CLOUD_S3_SECRET_ACCESS_KEY${suffix}`,
				};
	const bucket = env(names.bucket);
	if (bucket === null) return null;
	const values = {
		S3_ENDPOINT: env("S3_ENDPOINT"),
		S3_REGION: env("S3_REGION"),
		[names.accessKeyId]: env(names.accessKeyId),
		[names.secretAccessKey]: secret(names.secretAccessKey),
	};
	const missing = Object.entries(values)
		.filter(([, value]) => value === null)
		.map(([key]) => key);
	if (missing.length > 0)
		throw new Error(`${missing.join(", ")} must be set with ${names.bucket}`);
	return {
		endpoint: values.S3_ENDPOINT ?? "",
		region: values.S3_REGION ?? "",
		bucket,
		accessKeyId: values[names.accessKeyId] ?? "",
		secretAccessKey: values[names.secretAccessKey] ?? "",
	};
}

export interface CloudSettings {
	/** CLOUD_EDGE_SECRET: the edge sends it on every request it forwards. */
	edgeSecret: string;
	/** CLOUD_OWNER_EMAIL: the Project owner, this app's admin. */
	ownerEmail: string;
	/** CLOUD_PUBLIC_URL: `https://<host>`; the CSRF origin. */
	publicUrl: string;
}

/** Cloud's env contract, or null outside Cloud (CLOUD_EDGE_SECRET unset). */
export function cloudSettings(): CloudSettings | null {
	const edgeSecret = secret("CLOUD_EDGE_SECRET");
	if (edgeSecret === null) return null;
	const ownerEmail = env("CLOUD_OWNER_EMAIL");
	if (ownerEmail === null)
		throw new Error("CLOUD_OWNER_EMAIL must be set with CLOUD_EDGE_SECRET");
	const publicUrl = env("CLOUD_PUBLIC_URL");
	if (publicUrl === null)
		throw new Error("CLOUD_PUBLIC_URL must be set with CLOUD_EDGE_SECRET");
	return { edgeSecret, ownerEmail, publicUrl };
}

/** True when the app runs on Cloud, behind its edge. */
export function isCloud(): boolean {
	return secret("CLOUD_EDGE_SECRET") !== null;
}

/** The identity config in cloud mode. Throws outside Cloud. */
export function cloudAuthConfig(): CloudAuthConfig {
	const cloud = cloudSettings();
	if (cloud === null) throw new Error("CLOUD_EDGE_SECRET is not set");
	return {
		appSlug: app.slug,
		edgeSecret: cloud.edgeSecret,
		ownerEmail: cloud.ownerEmail,
		publicUrl: cloud.publicUrl,
	};
}

export function metricsPort(): number | null {
	return parseMetricsPort(runtimeEnv.METRICS_PORT);
}

/** The service fields for logs and telemetry. */
export function serviceInfo(): {
	name: string;
	version: string;
	environment: string;
} {
	return {
		name: app.slug,
		// The image sets SERVICE_VERSION to the commit it was built from.
		version: env("SERVICE_VERSION") ?? "dev",
		environment:
			env("DEPLOYMENT_ENVIRONMENT") ??
			(runtimeEnv.NODE_ENV === "production" ? "production" : "dev"),
	};
}

export interface TelemetrySettings {
	writeKey: string;
	/** The event pipeline inside the cluster, for server-side events. */
	eventsUrl: string;
	siteId: string;
	/**
	 * The browser's GlitchTip DSN, `https://<key>@<app host>/_t/x/<project>`:
	 * the app's web project, whose key is public.
	 */
	browserDsn: string | null;
	productionHosts: readonly string[];
	release: string;
	environment: string;
}

const OFF = new Set(["off", "false", "0", "no"]);

/**
 * Telemetry settings, or null when it is off: `app.telemetry.enabled` is
 * false, TELEMETRY is off, or no write key is configured (local runs, tests).
 */
export function telemetrySettings(): TelemetrySettings | null {
	if (!app.telemetry.enabled) return null;
	if (OFF.has((env("TELEMETRY") ?? "").toLowerCase())) return null;
	const writeKey = secret("TELEMETRY_WRITE_KEY");
	if (writeKey === null) return null;
	const service = serviceInfo();
	return {
		writeKey,
		eventsUrl:
			env("TELEMETRY_EVENTS_URL") ??
			"http://event-pipeline.rybbit.svc.cluster.local",
		siteId: env("TELEMETRY_SITE_ID") ?? app.telemetry.siteId,
		browserDsn: env("SENTRY_BROWSER_DSN"),
		productionHosts: app.telemetry.productionHosts,
		release: service.version,
		environment: service.environment,
	};
}

/**
 * The server's GlitchTip DSN (SENTRY_DSN): the app's server project, reached
 * inside the cluster, with a key that stays secret. Errors are reported with
 * it whether or not product events are on; null when unset or TELEMETRY is off.
 */
export function serverErrorDsn(): string | null {
	if (OFF.has((env("TELEMETRY") ?? "").toLowerCase())) return null;
	return secret("SENTRY_DSN");
}

/** The identity config. `db` is passed in so this module stays free of the pool. */
export function authConfig(db: () => AuthDb): AppAuthConfig {
	const discoveryUrl = env("OIDC_DISCOVERY_URL");
	const clientId = env("OIDC_CLIENT_ID");
	const clientSecret = secret("OIDC_CLIENT_SECRET");
	const audiences = list("API_TOKEN_AUDIENCES");
	return {
		appName: app.displayName,
		appSlug: app.slug,
		db,
		publicOrigins: list("PUBLIC_ORIGINS"),
		betterAuthSecret: secret("BETTER_AUTH_SECRET"),
		oidc:
			discoveryUrl && clientId && clientSecret
				? { discoveryUrl, clientId, clientSecret }
				: null,
		...(audiences.length > 0 ? { apiTokenAudiences: audiences } : {}),
		authentik: {
			apiUrl: env("AUTHENTIK_API_URL"),
			readerToken: secret("AUTHENTIK_READER_TOKEN"),
			approverToken: secret("AUTHENTIK_APPROVER_TOKEN"),
			usersGroupPk: env("AUTHENTIK_USERS_GROUP_ID"),
		},
		groups: {
			users: env("AUTH_USERS_GROUP") ?? app.usersGroup,
			admins: env("AUTH_ADMINS_GROUP") ?? app.adminsGroup,
			agents: env("AUTH_AGENTS_GROUP") ?? app.agentsGroup,
		},
		signup: signupMode(),
		// DEV_USER is a dev and test fallback, honoured only when NODE_ENV is
		// exactly development or test (and @viktorbarzin/auth ignores it while
		// OIDC is configured).
		devUser: isDevOrTest() ? env("DEV_USER") : null,
	};
}

// ---------------------------------------------------------------------------
// Jobs: secrets, outside services and the test fakes. The worker reads its
// settings here too, so this stays the only reader of process.env.

/** Decoded APP_ENCRYPTION_KEY and APP_ENCRYPTION_KEY_PREVIOUS (research R6). */
export interface EncryptionKeys {
	current: Uint8Array;
	previous: Uint8Array | null;
}

function aesKey(name: string): Uint8Array | null {
	const value = secret(name);
	if (value === null) return null;
	const bytes = Uint8Array.from(Buffer.from(value, "base64"));
	if (bytes.length !== 32)
		throw new Error(`${name} must be 32 bytes, base64 (got ${bytes.length})`);
	return bytes;
}

/** The credential keys; null when APP_ENCRYPTION_KEY is unset. */
export function encryptionKeys(): EncryptionKeys | null {
	const current = aesKey("APP_ENCRYPTION_KEY");
	if (current === null) {
		if (secret("APP_ENCRYPTION_KEY_PREVIOUS") !== null)
			throw new Error(
				"APP_ENCRYPTION_KEY_PREVIOUS is set without APP_ENCRYPTION_KEY",
			);
		return null;
	}
	return { current, previous: aesKey("APP_ENCRYPTION_KEY_PREVIOUS") };
}

/** The Google OAuth web client (research R1); null when unset. */
export function googleOAuth(): {
	clientId: string;
	clientSecret: string;
} | null {
	const clientId = env("GOOGLE_CLIENT_ID");
	const clientSecret = secret("GOOGLE_CLIENT_SECRET");
	if (clientId === null && clientSecret === null) return null;
	if (clientId === null || clientSecret === null)
		throw new Error("GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET go together");
	return { clientId, clientSecret };
}

/** GMAIL_CONNECT: `off` hides Gmail connect (research R1). Default `on`. */
export function gmailConnect(): "on" | "off" {
	const value = (env("GMAIL_CONNECT") ?? "on").toLowerCase();
	if (value === "on" || value === "off") return value;
	throw new Error(`GMAIL_CONNECT must be "on" or "off" (got "${value}")`);
}

/** claude-agent-service's restricted pod, the Admin's house model (research R4). */
export function claudeAgent(): { url: string; token: string } | null {
	const url = env("CLAUDE_AGENT_URL");
	const token = secret("CLAUDE_AGENT_TOKEN");
	if (url === null || token === null) return null;
	return { url: url.replace(/\/+$/, ""), token };
}

export interface SmtpSettings {
	host: string;
	port: number;
	/** The certificate name when `host` is an in-cluster Service. */
	tlsServername: string | null;
	user: string;
	password: string;
}

/** The noreply@ account for the Digest (research R10); null when unset. */
export function smtpSettings(): SmtpSettings | null {
	const host = env("SMTP_HOST");
	if (host === null) return null;
	const user = env("SMTP_USER");
	const password = secret("SMTP_PASSWORD");
	if (user === null || password === null)
		throw new Error("SMTP_USER and SMTP_PASSWORD must be set with SMTP_HOST");
	return {
		host,
		port: port("SMTP_PORT", 587),
		tlsServername: env("SMTP_TLS_SERVERNAME"),
		user,
		password,
	};
}

function port(name: string, fallback: number): number {
	const raw = env(name);
	if (raw === null) return fallback;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 1 || value > 65_535)
		throw new Error(`${name} must be a port number (got "${raw}")`);
	return value;
}

/**
 * MAILBOX_HOST_ALIASES, `public=internal` pairs separated by commas: a
 * mailbox host the User enters, mapped to the in-cluster host it is reached
 * at, with the public name kept as TLS servername (research R2).
 */
export function mailboxHostAliases(): ReadonlyMap<string, string> {
	const aliases = new Map<string, string>();
	for (const pair of list("MAILBOX_HOST_ALIASES")) {
		const [from, to, ...rest] = pair.split("=").map((part) => part.trim());
		if (!from || !to || rest.length > 0)
			throw new Error(
				`MAILBOX_HOST_ALIASES entries are host=host (got "${pair}")`,
			);
		aliases.set(from.toLowerCase(), to.toLowerCase());
	}
	return aliases;
}

export interface ChangedetectionSettings {
	baseUrl: string | null;
	apiKey: string | null;
	/** The bearer token the webhook must carry; null refuses every call. */
	webhookToken: string | null;
}

export function changedetectionSettings(): ChangedetectionSettings {
	return {
		baseUrl: env("CDIO_BASE_URL")?.replace(/\/+$/, "") ?? null,
		apiKey: secret("CDIO_API_KEY"),
		webhookToken: secret("CDIO_WEBHOOK_TOKEN"),
	};
}

/** JOB_POOL_MAX: the worker's connections, pg-boss 1 plus Drizzle the rest. Default 3. */
export function jobPoolMax(): number {
	const raw = env("JOB_POOL_MAX");
	if (raw === null) return 3;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 2)
		throw new Error(`JOB_POOL_MAX must be a whole number >= 2 (got "${raw}")`);
	return value;
}

/**
 * The app's public base URL, for the Google redirect URI and Digest links:
 * the first PUBLIC_ORIGINS entry, or CLOUD_PUBLIC_URL on Cloud. Null when
 * neither is set (a dev server with DEV_USER).
 */
export function publicBaseUrl(): string | null {
	const origin = list("PUBLIC_ORIGINS")[0] ?? env("CLOUD_PUBLIC_URL");
	return origin ? origin.replace(/\/+$/, "") : null;
}

/**
 * The worker's boot check: outside dev and test the Digest needs the app's
 * address for its links, so a deploy without PUBLIC_ORIGINS (or
 * CLOUD_PUBLIC_URL) fails at start, where the rollout shows it, instead of
 * failing every Digest.
 */
export function assertPublicBaseUrl(): void {
	if (!isDevOrTest() && publicBaseUrl() === null)
		throw new Error(
			"PUBLIC_ORIGINS must be set: the Digest's links need the app's address",
		);
}

/**
 * FAKE_EXTERNALS=fixtures wires the fixture fakes (src/server/fakes) into
 * the web server and the worker in place of Google, IMAP, SMTP, the LLM
 * providers and the job boards. Refused unless NODE_ENV is exactly `test`,
 * so a stray value can never fake a production mailbox.
 */
export function fakeExternals(): boolean {
	const value = env("FAKE_EXTERNALS");
	if (value === null) return false;
	if (value !== "fixtures")
		throw new Error(`FAKE_EXTERNALS must be "fixtures" (got "${value}")`);
	if (runtimeEnv.NODE_ENV !== "test")
		throw new Error("FAKE_EXTERNALS is refused unless NODE_ENV=test");
	return true;
}

/** FAKE_STATE_DIR: where the fakes keep their inboxes and call records. Required with fakes. */
export function fakeStateDir(): string {
	const dir = env("FAKE_STATE_DIR");
	if (dir === null)
		throw new Error("FAKE_STATE_DIR must be set with FAKE_EXTERNALS");
	return dir;
}

/** TEST_DATABASE_URL: an admin URL where tests create throwaway databases; null outside tests. */
export function testDatabaseUrl(): string | null {
	return env("TEST_DATABASE_URL");
}
