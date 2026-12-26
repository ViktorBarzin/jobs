/**
 * One agent operation (spec 003 contracts/operations.md): the MCP tool
 * name, the REST method and path, the scope, the zod input and output, and
 * `run`, which calls the same `*.server.ts` function as the web's server
 * function. REST input is path params plus query (GET) or JSON body
 * (others), merged and parsed by `input`; so every `{param}` of `path` is
 * a key of `input`.
 */
import { ApiError } from "@viktorbarzin/runtime";
import type { z } from "zod";

import type { Db } from "../db.server";
import { publicBaseUrl } from "../env.server";
import { externals } from "../externals/index.server";
import type { Clock } from "../externals/types";
import { type JobSender, webJobs } from "../jobs/send.server";
import type { Caller, OperationAccess, Scope } from "./caller.server";

export type HttpMethod = "GET" | "POST" | "PUT" | "DELETE";

/** MCP tool annotations beyond `readOnlyHint`, which follows `scope: "read"`. */
export interface OperationAnnotations {
	/** `destructiveHint`: deletes or disconnects something. */
	destructive?: true;
	/** `openWorldHint`: reaches outside Jobs, e.g. sends mail. */
	openWorld?: true;
}

/** What `run` gets: the database, the caller, the job sender, the clock and the public origin. */
export interface OperationContext {
	db: Db;
	caller: Caller;
	jobs: JobSender;
	clock: Clock;
	/** `https://jobs.viktorbarzin.me`, or the request's origin when PUBLIC_BASE_URL is unset. */
	origin: string;
}

export interface Operation<
	I extends z.ZodObject = z.ZodObject,
	O extends z.ZodType = z.ZodType,
> extends OperationAccess {
	/** The MCP tool name, snake_case, e.g. `list_threads`. */
	name: string;
	method: HttpMethod;
	/** Under `/api/v1`, with `{param}` for path parameters, e.g. `/threads/{id}`. */
	path: string;
	scope: Scope;
	admin?: true;
	/** One line, for the tool title and the OpenAPI summary. */
	summary: string;
	description?: string;
	/** The web server function it mirrors (the contract table), for the parity test; null when the web has none. */
	webFunction: string | null;
	annotations: OperationAnnotations;
	input: I;
	output: O;
	/** Method syntax on purpose: the registry holds operations of every input type. */
	run(ctx: OperationContext, input: z.output<I>): Promise<z.input<O>>;
}

/** Any operation, as the registry holds them. */
export type AnyOperation = Operation<z.ZodObject, z.ZodType>;

/** Types an operation entry; adds nothing at run time. */
export function defineOperation<I extends z.ZodObject, O extends z.ZodType>(
	op: Operation<I, O>,
): Operation<I, O> {
	return op;
}

/** 501 `not_built`: an operation whose `run` is not written yet. */
export function notBuilt(name: string): never {
	throw new ApiError(501, "not_built", `${name} is not built yet`);
}

/** The context for one request's operation, on the web pool. */
export function operationContext(
	request: Request,
	caller: Caller,
	db: Db,
): OperationContext {
	return {
		db,
		caller,
		jobs: webJobs,
		clock: externals(db).clock,
		origin: publicBaseUrl() ?? new URL(request.url).origin,
	};
}

/** The `{param}` names of a path, in order. */
export function pathParams(path: string): string[] {
	return [...path.matchAll(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g)].map(
		(m) => m[1] ?? "",
	);
}
