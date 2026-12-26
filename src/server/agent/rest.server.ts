/**
 * REST under `/api/v1` (spec 003 `api.rest`, plan "REST"): the request's
 * method and path pick an operation of the registry; its input is the path
 * parameters plus the query (GET) or the JSON body (POST, PUT, DELETE),
 * parsed by the entry's zod schema. The answer is the operation's JSON.
 * Errors use the envelope of `agentApi` (caller.server.ts).
 */
import { ApiError, errorResponse } from "@viktorbarzin/runtime";
import { z } from "zod";

import { pool } from "../db.server";
import { agentApi } from "./caller.server";
import {
	type AnyOperation,
	type HttpMethod,
	operationContext,
} from "./operation.server";
import { operations } from "./operations.server";
import { callOperation } from "./ops/core/call.server";

export const REST_PREFIX = "/api/v1";

export type RouteMatch =
	| { kind: "operation"; op: AnyOperation; params: Record<string, string> }
	/** The path exists, with other methods. */
	| { kind: "method"; allow: HttpMethod[] }
	| { kind: "none" };

function segments(path: string): string[] {
	return path.split("/").filter((s) => s !== "");
}

/** The `{param}` values of `path` against `template`, or null when it does not match. */
function matchPath(
	template: string,
	path: string,
): Record<string, string> | null {
	const want = segments(template);
	const got = segments(path);
	if (want.length !== got.length) return null;
	const params: Record<string, string> = {};
	for (const [i, part] of want.entries()) {
		const value = got[i] ?? "";
		const param = /^\{([A-Za-z_][A-Za-z0-9_]*)\}$/.exec(part)?.[1];
		if (param) {
			try {
				params[param] = decodeURIComponent(value);
			} catch {
				return null;
			}
		} else if (part !== value) return null;
	}
	return params;
}

/** The operation for `method` and `path` (below `/api/v1`), the methods the path has, or none. */
export function matchRoute(
	ops: readonly AnyOperation[],
	method: string,
	path: string,
): RouteMatch {
	const allow: HttpMethod[] = [];
	for (const op of ops) {
		const params = matchPath(op.path, path);
		if (!params) continue;
		if (op.method === method) return { kind: "operation", op, params };
		allow.push(op.method);
	}
	return allow.length > 0 ? { kind: "method", allow } : { kind: "none" };
}

type FieldKind = "array" | "boolean" | "number" | "string";

/** How a query value of this field is read: a query has only strings. */
function fieldKind(schema: z.ZodType): FieldKind {
	if (
		schema instanceof z.ZodOptional ||
		schema instanceof z.ZodNullable ||
		schema instanceof z.ZodDefault
	)
		return fieldKind(schema.unwrap() as z.ZodType);
	if (schema instanceof z.ZodArray) return "array";
	if (schema instanceof z.ZodBoolean) return "boolean";
	if (schema instanceof z.ZodNumber) return "number";
	if (schema instanceof z.ZodLiteral) {
		const value: unknown = schema.value;
		return typeof value === "number"
			? "number"
			: typeof value === "boolean"
				? "boolean"
				: "string";
	}
	if (schema instanceof z.ZodUnion) {
		const [first] = schema.options;
		return first ? fieldKind(first as z.ZodType) : "string";
	}
	return "string";
}

function arrayElement(schema: z.ZodType): z.ZodType {
	if (
		schema instanceof z.ZodOptional ||
		schema instanceof z.ZodNullable ||
		schema instanceof z.ZodDefault
	)
		return arrayElement(schema.unwrap() as z.ZodType);
	return schema instanceof z.ZodArray ? (schema.element as z.ZodType) : schema;
}

function scalar(kind: FieldKind, raw: string): unknown {
	if (kind === "boolean")
		return raw === "true" ? true : raw === "false" ? false : raw;
	if (kind === "number") {
		const n = Number(raw);
		return raw.trim() !== "" && Number.isFinite(n) ? n : raw;
	}
	return raw;
}

/**
 * The query as the input's types: a list field takes every value of its
 * repeated key (`levels=senior&levels=staff`; one empty value is the empty
 * list), a boolean `true` or `false`, a number its digits. Keys the input
 * does not have are left for zod to drop.
 */
export function decodeQuery(
	input: z.ZodObject,
	query: URLSearchParams,
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const key of new Set(query.keys())) {
		const values = query.getAll(key);
		const field = input.shape[key] as z.ZodType | undefined;
		if (!field) {
			out[key] = values[0];
			continue;
		}
		const kind = fieldKind(field);
		if (kind === "array") {
			const element = fieldKind(arrayElement(field));
			out[key] =
				values.length === 1 && values[0] === ""
					? []
					: values.map((v) => scalar(element, v));
		} else out[key] = scalar(kind, values[0] ?? "");
	}
	return out;
}

/** The JSON body as an object; an empty body is `{}`. */
async function jsonBody(request: Request): Promise<Record<string, unknown>> {
	const text = await request.text();
	if (text.trim() === "") return {};
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new ApiError(400, "validation_error", "the body is not JSON");
	}
	if (typeof value !== "object" || value === null || Array.isArray(value))
		throw new ApiError(
			400,
			"validation_error",
			"the body must be a JSON object",
		);
	return value as Record<string, unknown>;
}

/** Path parameters over the query (GET) or the body (others): a path value wins. */
export async function restInput(
	op: AnyOperation,
	params: Record<string, string>,
	request: Request,
): Promise<Record<string, unknown>> {
	const rest =
		op.method === "GET"
			? decodeQuery(op.input, new URL(request.url).searchParams)
			: await jsonBody(request);
	return { ...rest, ...params };
}

/** The `/api/v1/*` handler: caller, rate count, route, scope, input, run. */
export function handleRest(request: Request): Promise<Response> {
	return agentApi(request, async (caller) => {
		const pathname = new URL(request.url).pathname;
		const path = pathname.startsWith(REST_PREFIX)
			? pathname.slice(REST_PREFIX.length)
			: pathname;
		const match = matchRoute(operations(), request.method, path);
		if (match.kind === "none")
			throw new ApiError(404, "not_found", "no such operation");
		if (match.kind === "method")
			return errorResponse(
				405,
				"method_not_allowed",
				`use ${match.allow.join(" or ")}`,
				{ allow: match.allow.join(", ") },
			);
		const ctx = operationContext(request, caller, pool.getDb());
		const { op, params } = match;
		const answer = await callOperation(op, ctx, () =>
			restInput(op, params, request),
		);
		return Response.json(answer);
	});
}
