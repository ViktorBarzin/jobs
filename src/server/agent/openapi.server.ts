/**
 * The OpenAPI 3.1 document for `/api/v1` (spec 003 `api.rest`,
 * contracts/operations.md "OpenAPI"), built from the operation registry
 * with zod's own `z.toJSONSchema`: draft 2020-12, the JSON Schema dialect
 * of OpenAPI 3.1. Inputs use `io: "input"`, answers `io: "output"`. GET
 * inputs are query parameters; other methods take a JSON body; `{param}`s
 * are path parameters either way.
 */
import { z } from "zod";

import { serviceInfo } from "../env.server";
import { type AnyOperation, pathParams } from "./operation.server";
import { operations } from "./operations.server";
import { REST_PREFIX } from "./rest.server";

type Json = Record<string, unknown>;

interface ObjectSchema extends Json {
	properties?: Record<string, Json>;
	required?: string[];
}

/** `schema` as JSON Schema 2020-12, without `$schema`; anything zod cannot express is `{}`. */
export function jsonSchemaOf(schema: z.ZodType, io: "input" | "output"): Json {
	const { $schema: _, ...rest } = z.toJSONSchema(schema, {
		io,
		unrepresentable: "any",
	}) as Json;
	return rest;
}

/** The input's object schema without the path parameters. */
function inputWithout(op: AnyOperation, omit: string[]): ObjectSchema {
	const schema = jsonSchemaOf(op.input, "input") as ObjectSchema;
	const properties = Object.fromEntries(
		Object.entries(schema.properties ?? {}).filter(([k]) => !omit.includes(k)),
	);
	const required = (schema.required ?? []).filter((k) => !omit.includes(k));
	const { properties: _all, required: _allRequired, ...rest } = schema;
	return { ...rest, properties, ...(required.length > 0 ? { required } : {}) };
}

function parameters(op: AnyOperation): Json[] {
	const inPath = pathParams(op.path);
	const all = jsonSchemaOf(op.input, "input") as ObjectSchema;
	const out: Json[] = inPath.map((name) => ({
		name,
		in: "path",
		required: true,
		schema: all.properties?.[name] ?? { type: "string" },
	}));
	if (op.method !== "GET") return out;
	const query = inputWithout(op, inPath);
	for (const [name, schema] of Object.entries(query.properties ?? {}))
		out.push({
			name,
			in: "query",
			required: (query.required ?? []).includes(name),
			...(typeof schema.description === "string"
				? { description: schema.description }
				: {}),
			schema,
			...(schema.type === "array" ? { style: "form", explode: true } : {}),
		});
	return out;
}

function requestBody(op: AnyOperation): Json | null {
	if (op.method === "GET") return null;
	const body = inputWithout(op, pathParams(op.path));
	if (Object.keys(body.properties ?? {}).length === 0) return null;
	return {
		required: (body.required ?? []).length > 0,
		content: { "application/json": { schema: body } },
	};
}

const ERRORS: Record<string, string> = {
	"400":
		"validation_error: the input does not match; details names each field.",
	"401":
		"unauthorized (no or a bad credential) or invalid_api_key (unknown, expired or revoked).",
	"403":
		"read_only_key (a write with a Read only key), forbidden (Admin only) or access_pending.",
	"404": "not_found, also for another User's id.",
	"429":
		"rate_limited: over 120 requests a minute; Retry-After gives the seconds.",
};

const ErrorEnvelope: Json = {
	type: "object",
	properties: {
		error: {
			type: "object",
			properties: {
				code: { type: "string" },
				message: { type: "string" },
				details: {
					type: "array",
					items: {
						type: "object",
						properties: {
							path: { type: "array", items: { type: "string" } },
							message: { type: "string" },
						},
					},
				},
			},
			required: ["code", "message"],
		},
	},
	required: ["error"],
};

function operation(op: AnyOperation): Json {
	const body = requestBody(op);
	const needs =
		op.scope === "read" ? "A Read only or Full key." : "A Full key.";
	return {
		operationId: op.name,
		summary: op.summary,
		description: [op.description, op.admin ? `${needs} Admin only.` : needs]
			.filter(Boolean)
			.join("\n\n"),
		"x-scope": op.scope,
		...(op.admin ? { "x-admin": true } : {}),
		parameters: parameters(op),
		...(body ? { requestBody: body } : {}),
		responses: {
			"200": {
				description: "OK",
				content: {
					"application/json": { schema: jsonSchemaOf(op.output, "output") },
				},
			},
			...Object.fromEntries(
				Object.entries(ERRORS).map(([status, description]) => [
					status,
					{
						description,
						content: {
							"application/json": {
								schema: { $ref: "#/components/schemas/Error" },
							},
						},
					},
				]),
			),
		},
	};
}

/** The document, with `origin` (e.g. https://jobs.viktorbarzin.me) as its server. */
export function openApiDocument(origin: string): Json {
	const paths: Record<string, Json> = {};
	for (const op of operations()) {
		const path = paths[op.path] ?? {};
		path[op.method.toLowerCase()] = operation(op);
		paths[op.path] = path;
	}
	return {
		openapi: "3.1.0",
		info: {
			title: "Jobs",
			version: serviceInfo().version,
			description: [
				"Jobs reads recruiter mail, drafts replies and reads the job market. Every operation acts as the User the credential belongs to.",
				"Start with GET /me, then GET /threads?view=waiting. The same operations are MCP tools at /api/mcp. Make an API Key in Settings; /agents has the steps.",
			].join("\n\n"),
		},
		servers: [{ url: `${origin}${REST_PREFIX}` }],
		security: [{ bearer: [] }],
		paths,
		components: {
			securitySchemes: {
				bearer: {
					type: "http",
					scheme: "bearer",
					description:
						"A Jobs API Key (jobs_..., made in Settings > API Keys, Full or Read only) or an Authentik JWT. Only the Authorization header counts.",
				},
			},
			schemas: { Error: ErrorEnvelope },
		},
	};
}
