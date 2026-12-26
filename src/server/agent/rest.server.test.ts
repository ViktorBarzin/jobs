/**
 * REST routing and input decoding (spec 003 `api.rest`, plan "REST"): the
 * method and path pick the registry entry, path parameters come out by
 * name, and a query string becomes the input's types. No database.
 */
import { describe, expect, test } from "bun:test";

import { pathParams } from "./operation.server";
import { operations } from "./operations.server";
import { decodeQuery, matchRoute } from "./rest.server";

const ID = "0f6a3c1e-9a1b-4c7d-8e2f-123456789abc";

function opNamed(name: string) {
	const op = operations().find((o) => o.name === name);
	if (!op) throw new Error(`no operation ${name}`);
	return op;
}

describe("api.rest: routing", () => {
	test("api.rest: every operation's method and path route back to it", () => {
		for (const op of operations()) {
			const path = op.path.replace(/\{[^}]+\}/g, ID);
			const match = matchRoute(operations(), op.method, path);
			expect({
				op: op.name,
				routed: match.kind === "operation" ? match.op.name : match.kind,
			}).toEqual({
				op: op.name,
				routed: op.name,
			});
		}
	});

	test("api.rest: path parameters come out by name", () => {
		expect(matchRoute(operations(), "POST", `/drafts/${ID}/approve`)).toEqual({
			kind: "operation",
			op: opNamed("approve_draft"),
			params: { draftId: ID },
		});
		expect(matchRoute(operations(), "GET", `/threads/${ID}/research`)).toEqual({
			kind: "operation",
			op: opNamed("get_research"),
			params: { threadId: ID },
		});
		expect(matchRoute(operations(), "GET", "/roles/notices")).toEqual({
			kind: "operation",
			op: opNamed("list_source_notices"),
			params: {},
		});
	});

	test("api.rest: a known path with another method names the methods it has; an unknown path is none", () => {
		expect(matchRoute(operations(), "PATCH", "/profile")).toEqual({
			kind: "method",
			allow: ["GET", "PUT"],
		});
		expect(matchRoute(operations(), "GET", "/nothing-here")).toEqual({
			kind: "none",
		});
		expect(matchRoute(operations(), "GET", "/threads/a/b/c")).toEqual({
			kind: "none",
		});
	});

	test("every path parameter of every entry is named in its path once", () => {
		for (const op of operations()) {
			const params = pathParams(op.path);
			expect(new Set(params).size).toBe(params.length);
		}
	});
});

describe("api.rest: query decoding", () => {
	test("api.rest: a repeated key is a list, true and false are booleans, one empty value is the empty list", () => {
		const query = new URLSearchParams(
			"levels=senior&levels=staff&remoteOnly=true&withPayOnly=false&locations=&q=rust",
		);
		const input = decodeQuery(opNamed("list_roles").input, query);
		expect(input).toEqual({
			levels: ["senior", "staff"],
			remoteOnly: true,
			withPayOnly: false,
			locations: [],
			q: "rust",
		});
		expect(opNamed("list_roles").input.parse(input)).toEqual(input);
	});

	test("api.rest: a number field reads its digits; a bad value is left for zod to refuse", () => {
		const usage = opNamed("admin_usage").input;
		expect(
			usage.parse(decodeQuery(usage, new URLSearchParams("days=30"))),
		).toEqual({
			days: 30,
		});
		expect(
			usage.safeParse(decodeQuery(usage, new URLSearchParams("days=thirty")))
				.success,
		).toBe(false);
	});

	test("api.rest: keys the input does not have are dropped by its schema", () => {
		const threads = opNamed("list_threads").input;
		expect(
			threads.parse(
				decodeQuery(
					threads,
					new URLSearchParams("view=waiting&api_key=jobs_x"),
				),
			),
		).toEqual({ view: "waiting" });
	});
});
