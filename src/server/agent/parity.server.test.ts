/**
 * Web parity (spec 003 `outcome.web-parity`, `api.full`): every server
 * function the web calls (`export const x = createServerFn` under
 * src/server) is an operation's `webFunction`, or is web only by design
 * (`WEB_ONLY`, contracts/operations.md). One direction: a new server
 * function without an operation fails here. No database.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { Glob } from "bun";

import { operations, WEB_ONLY } from "./operations.server";

const SERVER_DIR = join(import.meta.dir, "..");

function serverFunctions(): { name: string; file: string }[] {
	const found: { name: string; file: string }[] = [];
	for (const file of new Glob("**/*.ts").scanSync(SERVER_DIR)) {
		if (file.endsWith(".test.ts")) continue;
		const text = readFileSync(join(SERVER_DIR, file), "utf8");
		for (const m of text.matchAll(
			/export\s+const\s+(\w+)\s*=\s*createServerFn\b/g,
		))
			found.push({
				name: m[1] ?? "",
				file: relative(SERVER_DIR, join(SERVER_DIR, file)),
			});
	}
	return found;
}

describe("outcome.web-parity", () => {
	test("outcome.web-parity: the scan finds the web's server functions", () => {
		const names = serverFunctions().map((f) => f.name);
		for (const known of [
			"getMe",
			"listInbox",
			"approveDraft",
			"cancelAutoProbe",
			"deleteAccount",
		])
			expect(names).toContain(known);
	});

	test("outcome.web-parity: every createServerFn export under src/server is an operation's webFunction or web only", () => {
		const covered = new Set<string>([
			...operations().flatMap((op) => (op.webFunction ? [op.webFunction] : [])),
			...WEB_ONLY,
		]);
		const missing = serverFunctions().filter((f) => !covered.has(f.name));
		expect(missing).toEqual([]);
	});

	test("outcome.web-parity: no two operations mirror the same web function", () => {
		const mirrored = operations().flatMap((op) =>
			op.webFunction ? [op.webFunction] : [],
		);
		expect(new Set(mirrored).size).toBe(mirrored.length);
	});
});
