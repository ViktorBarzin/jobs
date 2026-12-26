/**
 * The OpenAPI document (spec 003 `api.rest`, contracts/operations.md
 * "OpenAPI"): 3.1.0, one operation per registry entry with the entry's
 * schemas, path parameters, GET query parameters, JSON bodies, the error
 * envelope and the bearer scheme. No database.
 */
import { describe, expect, test } from "bun:test";

import { openApiDocument } from "./openapi.server";
import { pathParams } from "./operation.server";
import { operations } from "./operations.server";

interface Parameter {
	name: string;
	in: "path" | "query";
	required: boolean;
	schema: Record<string, unknown>;
}

interface OperationObject {
	operationId: string;
	"x-scope": string;
	parameters: Parameter[];
	requestBody?: {
		content: {
			"application/json": {
				schema: { properties?: Record<string, unknown>; required?: string[] };
			};
		};
	};
	responses: Record<
		string,
		{ content: { "application/json": { schema: Record<string, unknown> } } }
	>;
}

interface Document {
	openapi: string;
	servers: { url: string }[];
	paths: Record<string, Record<string, OperationObject>>;
	components: {
		securitySchemes: {
			bearer: { type: string; scheme: string; description: string };
		};
	};
}

const doc = openApiDocument("https://jobs.example") as unknown as Document;

function find(name: string): OperationObject {
	const op = operations().find((o) => o.name === name);
	if (!op) throw new Error(`no operation ${name}`);
	const found = doc.paths[op.path]?.[op.method.toLowerCase()];
	if (!found) throw new Error(`no document entry for ${name}`);
	return found;
}

describe("api.rest: the OpenAPI document", () => {
	test("api.rest: OpenAPI 3.1.0 served under /api/v1 with the bearer scheme for an API Key or an Authentik JWT", () => {
		expect(doc.openapi).toBe("3.1.0");
		expect(doc.servers).toEqual([{ url: "https://jobs.example/api/v1" }]);
		const bearer = doc.components.securitySchemes.bearer;
		expect({ type: bearer.type, scheme: bearer.scheme }).toEqual({
			type: "http",
			scheme: "bearer",
		});
		expect(bearer.description).toContain("API Key");
		expect(bearer.description).toContain("Authentik JWT");
	});

	test("api.one-operation-set: the OpenAPI document lists every registry entry by its tool name", () => {
		const listed = Object.values(doc.paths).flatMap((methods) =>
			Object.values(methods).map((o) => o.operationId),
		);
		expect(listed.sort()).toEqual(
			operations()
				.map((o) => o.name)
				.sort(),
		);
		for (const op of operations())
			expect({ name: op.name, scope: find(op.name)["x-scope"] }).toEqual({
				name: op.name,
				scope: op.scope,
			});
	});

	test("api.rest: path parameters are required path parameters, never body fields", () => {
		for (const op of operations()) {
			const entry = find(op.name);
			const inPath = entry.parameters.filter((p) => p.in === "path");
			expect(inPath.map((p) => p.name)).toEqual(pathParams(op.path));
			for (const p of inPath) expect(p.required).toBe(true);
			const body =
				entry.requestBody?.content["application/json"].schema.properties ?? {};
			for (const name of pathParams(op.path))
				expect(Object.keys(body)).not.toContain(name);
		}
	});

	test("api.rest: GET input is query parameters; other methods take a JSON body", () => {
		const roles = find("list_roles");
		expect(roles.requestBody).toBeUndefined();
		expect(
			roles.parameters.filter((p) => p.in === "query").map((p) => p.name),
		).toEqual([
			"q",
			"locations",
			"levels",
			"remoteOnly",
			"withPayOnly",
			"cursor",
		]);
		const threads = find("list_threads");
		expect(threads.parameters.find((p) => p.name === "view")?.required).toBe(
			true,
		);
		const approve = find("approve_draft");
		expect(
			Object.keys(
				approve.requestBody?.content["application/json"].schema.properties ??
					{},
			),
		).toEqual(["body"]);
		const account = find("delete_account");
		expect(
			account.requestBody?.content["application/json"].schema.required,
		).toEqual(["confirm"]);
	});

	test("api.rest: answers have the output schema; errors the envelope; no $schema inside", () => {
		const me = find("get_me").responses["200"]?.content["application/json"]
			.schema as { properties: Record<string, unknown> };
		expect(Object.keys(me.properties)).toContain("sub");
		for (const status of ["400", "401", "403", "404", "429"])
			expect(
				find("get_me").responses[status]?.content["application/json"].schema,
			).toEqual({ $ref: "#/components/schemas/Error" });
		expect(JSON.stringify(doc)).not.toContain('"$schema"');
	});
});
