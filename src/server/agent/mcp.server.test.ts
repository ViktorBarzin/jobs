/**
 * The MCP tool set (spec 003 `api.mcp`, contracts/operations.md "MCP"):
 * which tools a caller sees, their annotations and their schemas. The
 * protocol over HTTP is in agent-http.server.test.ts. No database.
 */
import { describe, expect, test } from "bun:test";

import type { Caller } from "./caller.server";
import { mcpOutputSchema, toolOf, toolsFor } from "./mcp.server";
import { operations } from "./operations.server";

function caller(scope: "read" | "full", admin = false): Caller {
	return {
		user: { sub: "s", username: "u", via: "token", member: true, admin },
		sub: "s",
		scope,
		keyId: "k",
	};
}

const names = (ops: readonly { name: string }[]) =>
	ops.map((o) => o.name).sort();

describe("api.mcp: the tools a caller sees", () => {
	test("api.mcp: a Read only key lists only reading tools; its writes stay callable to answer read_only_key", () => {
		const { listed, registered } = toolsFor(caller("read"));
		expect(listed.every((op) => op.scope === "read")).toBe(true);
		expect(names(listed)).toEqual(
			names(operations().filter((op) => op.scope === "read" && !op.admin)),
		);
		expect(names(registered)).toEqual(
			names(operations().filter((op) => !op.admin)),
		);
	});

	test("api.mcp: a Full key lists every tool but the Admin's; the Admin's Full key lists them all", () => {
		expect(names(toolsFor(caller("full")).listed)).toEqual(
			names(operations().filter((op) => !op.admin)),
		);
		expect(names(toolsFor(caller("full", true)).listed)).toEqual(
			names(operations()),
		);
	});
});

describe("api.mcp: tool definitions", () => {
	test("api.mcp: readOnlyHint on read tools; destructiveHint on the four deleting tools; openWorldHint on approve_draft", () => {
		const destructive = new Set([
			"delete_account",
			"disconnect_mailbox",
			"delete_llm_key",
			"revoke_api_key",
		]);
		for (const op of operations()) {
			const { annotations } = toolOf(op);
			expect({
				name: op.name,
				readOnly: annotations?.readOnlyHint,
				destructive: annotations?.destructiveHint ?? false,
				openWorld: annotations?.openWorldHint,
			}).toEqual({
				name: op.name,
				readOnly: op.scope === "read",
				destructive: destructive.has(op.name),
				openWorld: op.name === "approve_draft",
			});
		}
	});

	test("api.one-operation-set: every tool's input and answer are JSON objects from the registry's schemas", () => {
		for (const op of operations()) {
			const tool = toolOf(op);
			expect({
				name: tool.name,
				input: tool.inputSchema.type,
				output: tool.outputSchema?.type,
			}).toEqual({
				name: op.name,
				input: "object",
				output: "object",
			});
		}
		const list = operations().find((op) => op.name === "list_mailboxes");
		if (!list) throw new Error("no list_mailboxes");
		expect(Object.keys(mcpOutputSchema(list).shape)).toEqual(["result"]);
	});
});
