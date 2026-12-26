/**
 * The fixture HTTP client (test only): an HttpGet over URL-to-file maps.
 * Every `src/**\/__fixtures__/http/map.json` is merged; each maps a URL
 * (`"POST <url>"` for a POST, `"PUT <url>"` for a PUT) to a file beside the map, or to
 * `{ file?, body?, status?, contentType? }`. A URL in two maps is an error,
 * and an unmapped URL throws FixtureMissingError: no request ever leaves.
 *
 * Tests override answers through the state directory (`setHttpOverride`,
 * e.g. levels.fyi answering 202), and every call is recorded
 * (`readHttpCalls`), so a test can count requests.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { HttpGet, HttpResponse } from "../externals/types";
import {
	CallLog,
	FixtureMissingError,
	fixtureFiles,
	readJson,
	writeJson,
} from "./state.server";

export interface HttpFixture {
	/** A file, relative to the map that names it. */
	file?: string;
	body?: string;
	status?: number;
	contentType?: string;
}

interface Resolved {
	status: number;
	contentType: string;
	body: Uint8Array;
}

export interface HttpCallRecord {
	at: string;
	method: "GET" | "POST" | "PUT";
	url: string;
	status: number | null;
	body: string | null;
}

let loaded: Map<string, Resolved> | null = null;

function guessType(file: string): string {
	if (file.endsWith(".json")) return "application/json";
	if (file.endsWith(".html")) return "text/html; charset=utf-8";
	if (file.endsWith(".pdf")) return "application/pdf";
	if (file.endsWith(".xml")) return "application/xml";
	return "text/plain; charset=utf-8";
}

function resolveFixture(fixture: HttpFixture | string, base: string): Resolved {
	const spec: HttpFixture =
		typeof fixture === "string" ? { file: fixture } : fixture;
	const body =
		spec.file !== undefined
			? new Uint8Array(readFileSync(join(base, spec.file)))
			: new TextEncoder().encode(spec.body ?? "");
	return {
		status: spec.status ?? 200,
		contentType:
			spec.contentType ??
			(spec.file ? guessType(spec.file) : "text/plain; charset=utf-8"),
		body,
	};
}

function maps(): Map<string, Resolved> {
	if (loaded) return loaded;
	const merged = new Map<string, Resolved>();
	const from = new Map<string, string>();
	for (const mapFile of fixtureFiles("**/__fixtures__/http/map.json")) {
		const map = JSON.parse(readFileSync(mapFile, "utf8")) as Record<
			string,
			HttpFixture | string
		>;
		for (const [key, fixture] of Object.entries(map)) {
			if (key.startsWith("$")) continue;
			const other = from.get(key);
			if (other) throw new Error(`${key} is mapped in ${other} and ${mapFile}`);
			from.set(key, mapFile);
			merged.set(key, resolveFixture(fixture, dirname(mapFile)));
		}
	}
	loaded = merged;
	return merged;
}

function overridesFile(stateDir: string): string {
	return join(stateDir, "http", "overrides.json");
}

/** Answer `key` (`<url>` or `POST <url>`, `PUT <url>`) with this until cleared (null). */
export function setHttpOverride(
	stateDir: string,
	key: string,
	fixture: { status?: number; body?: string; contentType?: string } | null,
): void {
	const all = readJson<Record<string, HttpFixture>>(
		overridesFile(stateDir),
		{},
	);
	if (fixture === null) delete all[key];
	else all[key] = fixture;
	writeJson(overridesFile(stateDir), all);
}

export function readHttpCalls(stateDir: string): HttpCallRecord[] {
	return new CallLog<HttpCallRecord>(
		join(stateDir, "http", "calls.jsonl"),
	).all();
}

function respond(url: string, resolved: Resolved): HttpResponse {
	const headers = new Headers({ "content-type": resolved.contentType });
	const text = () => new TextDecoder().decode(resolved.body);
	return {
		status: resolved.status,
		headers,
		url,
		text: async () => text(),
		json: async () => JSON.parse(text()) as unknown,
		bytes: async () => resolved.body.slice(),
	};
}

export interface FixtureHttpOptions {
	stateDir: string | null;
	/** Extra entries ahead of the maps (unit tests): key to fixture, files relative to `base`. */
	entries?: Record<string, HttpFixture | string>;
	base?: string;
}

export function createFixtureHttp(
	options: FixtureHttpOptions,
): HttpGet & { calls(): HttpCallRecord[] } {
	const log = new CallLog<HttpCallRecord>(
		options.stateDir === null
			? null
			: join(options.stateDir, "http", "calls.jsonl"),
	);
	const extra = new Map<string, Resolved>();
	for (const [key, fixture] of Object.entries(options.entries ?? {}))
		extra.set(key, resolveFixture(fixture, options.base ?? process.cwd()));

	function lookup(key: string): Resolved | null {
		if (options.stateDir !== null) {
			const override = readJson<Record<string, HttpFixture>>(
				overridesFile(options.stateDir),
				{},
			)[key];
			if (override) return resolveFixture(override, process.cwd());
		}
		return extra.get(key) ?? maps().get(key) ?? null;
	}

	function call(
		method: "GET" | "POST" | "PUT",
		url: string,
		body: string | null,
	): HttpResponse {
		const key = method === "GET" ? url : `${method} ${url}`;
		const resolved = lookup(key);
		log.append({
			at: new Date().toISOString(),
			method,
			url,
			status: resolved?.status ?? null,
			body,
		});
		if (!resolved)
			throw new FixtureMissingError(`no HTTP fixture for ${method} ${url}`);
		return respond(url, resolved);
	}

	return {
		get: async (url) => call("GET", url, null),
		post: async (url, body) => call("POST", url, body),
		put: async (url, body) => call("PUT", url, body),
		calls: () => log.all(),
	};
}
