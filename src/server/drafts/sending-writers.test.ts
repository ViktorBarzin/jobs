/**
 * Two writers move a Draft to `sending` (spec 002 data-model.md, plan.md
 * Constraints): the Approval, `approveDraftFor`, and the Auto Probe,
 * `runAutoProbe`. This reads every source file under src and fails on any
 * other UPDATE that sets `state` to `sending`, in Drizzle or in SQL.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, relative } from "node:path";

const SRC = join(import.meta.dir, "../..");

/** A Drizzle `.set({ ... state: "sending" ... })`, or SQL `set ... state = 'sending'`. */
const WRITES = [
	/\.set\(\s*\{[^}]*?\bstate:\s*["']sending["']/g,
	/\bset\b[^;`]*?\bstate\s*=\s*'sending'/gi,
];

/** The top-level function or const a match sits in: the nearest unindented declaration above it. */
function enclosing(text: string, index: number): string {
	const names = [
		...text
			.slice(0, index)
			.matchAll(
				/^(?:export\s+)?(?:async\s+)?(?:function\s+(\w+)|const\s+(\w+))/gm,
			),
	];
	const last = names.at(-1);
	return last?.[1] ?? last?.[2] ?? "<top level>";
}

function writers(): string[] {
	const found: string[] = [];
	const glob = new Bun.Glob("**/*.{ts,tsx}");
	for (const path of glob.scanSync({ cwd: SRC, onlyFiles: true })) {
		if (/\.test\.tsx?$/.test(path) || path.endsWith(".gen.ts")) continue;
		const text = readFileSync(join(SRC, path), "utf8");
		// Both patterns need the word; the SQL one is slow on long files.
		if (!text.includes("sending")) continue;
		for (const pattern of WRITES)
			for (const match of text.matchAll(pattern))
				found.push(
					`${relative(SRC, join(SRC, path))}#${enclosing(text, match.index)}`,
				);
	}
	return found.sort();
}

describe("the writers of sending", () => {
	test("autoprobe.send-path, draft.approval-required: only approveDraftFor and runAutoProbe move a Draft to sending", () => {
		expect(writers()).toEqual([
			"server/drafts/auto-probe.server.ts#runAutoProbe",
			"server/inbox/inbox.server.ts#approveDraftFor",
		]);
	});

	test("the scan sees a third writer, in Drizzle or in SQL", () => {
		const drizzle = `async function sneaky() { await tx.update(drafts).set({ state: "sending", sentBy: null }); }`;
		const raw =
			"function rawSend() { return sql`update drafts set sent_by = null, state = 'sending' where id = 1`; }";
		for (const text of [drizzle, raw]) {
			const hits = WRITES.flatMap((p) => [...text.matchAll(p)]);
			expect(hits).toHaveLength(1);
		}
	});
});
