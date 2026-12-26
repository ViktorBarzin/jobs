/**
 * The operation registry's shape (spec 003 `api.one-operation-set`): names
 * and method + path pairs are unique, every `{param}` is an input key,
 * every entry is in the contract table, and the seeded Brief, Setup
 * Interview and API Key entries carry the contract's web function names.
 * Once every unit has landed, every contract name is present.
 */
import { describe, expect, test } from "bun:test";

import { pathParams } from "./operation.server";
import { CONTRACT_OPERATIONS, operations, WEB_ONLY } from "./operations.server";

/** The seeded entries and their web server functions, from the contract table. */
const SEEDED: Record<string, string> = {
	get_brief: "getBrief",
	save_brief: "saveBrief",
	set_auto_probe: "setAutoProbe",
	get_interview: "getInterview",
	start_interview: "startInterview",
	answer_interview: "answerRound",
	retry_interview: "retryRound",
	save_interview: "saveInterview",
	abandon_interview: "abandonInterview",
	list_api_keys: "listApiKeys",
	revoke_api_key: "revokeApiKey",
};

describe("api.one-operation-set: the registry", () => {
	const ops = operations();

	test("tool names are unique and snake_case", () => {
		const names = ops.map((op) => op.name);
		expect(new Set(names).size).toBe(names.length);
		for (const name of names) expect(name).toMatch(/^[a-z][a-z0-9_]*$/);
	});

	test("method + path pairs are unique", () => {
		const routes = ops.map((op) => `${op.method} ${op.path}`);
		expect(new Set(routes).size).toBe(routes.length);
	});

	test("every path parameter is a key of the input", () => {
		for (const op of ops) {
			expect(op.path.startsWith("/")).toBe(true);
			for (const param of pathParams(op.path))
				expect({
					op: op.name,
					param,
					inInput: param in op.input.shape,
				}).toEqual({ op: op.name, param, inInput: true });
		}
	});

	test("every entry is in the contract table", () => {
		const contract = new Set<string>(CONTRACT_OPERATIONS);
		for (const op of ops)
			expect({ name: op.name, inContract: contract.has(op.name) }).toEqual({
				name: op.name,
				inContract: true,
			});
	});

	test("the Brief, Setup Interview and API Key entries name the contract's web functions", () => {
		const byName = new Map(ops.map((op) => [op.name, op]));
		for (const [name, webFunction] of Object.entries(SEEDED))
			expect({ name, webFunction: byName.get(name)?.webFunction }).toEqual({
				name,
				webFunction,
			});
	});

	test("reads are GET and need only read scope; no write is GET", () => {
		for (const op of ops)
			if (op.method === "GET")
				expect({ op: op.name, scope: op.scope }).toEqual({
					op: op.name,
					scope: "read",
				});
	});

	test("the web-only list names no operation's web function", () => {
		const mirrored = new Set(ops.map((op) => op.webFunction));
		for (const name of WEB_ONLY) expect(mirrored.has(name)).toBe(false);
	});
});
