/**
 * The MCP server behind `/api/mcp` (spec 003 `api.mcp`,
 * contracts/operations.md "MCP"): one new server per request, bound to the
 * caller, with one tool per operation of the registry, stateless Streamable
 * HTTP with JSON answers. Nothing is kept between requests.
 *
 * Tools are registered for every operation the caller's Admin flag allows.
 * `tools/list` shows only those the key's scope allows too, so a Read only
 * key sees only reading tools; a write tool it calls by name still answers,
 * with the `read_only_key` error (spec 003 Edge Cases). That is why this
 * server lists tools itself, from the registry's own schemas, instead of
 * the SDK's list of registered tools.
 *
 * Every call goes through `callOperation`, as REST does: the SDK takes any
 * arguments object, and the entry's zod input parses it, so a bad input is
 * the same 400 envelope as over REST. A result is `structuredContent` plus
 * the same JSON as text; an answer that is not a JSON object (a list, a
 * union, null) is `{ "result": ... }`, since MCP structured content is an
 * object.
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
	DEFAULT_MAX_REQUEST_BODY_SIZE as DEFAULT_MAX_BODY,
	readRequestBody,
	requestBodyTooLargeMessage,
} from "@modelcontextprotocol/sdk/server/requestBody.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import {
	type CallToolResult,
	ListToolsRequestSchema,
	type Tool,
	type ToolAnnotations,
} from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { pool } from "../db.server";
import { serviceInfo } from "../env.server";
import { agentApi, agentErrorResponse, type Caller } from "./caller.server";
import { jsonSchemaOf } from "./openapi.server";
import { type AnyOperation, operationContext } from "./operation.server";
import { operations } from "./operations.server";
import { callOperation } from "./ops/core/call.server";

export const MCP_INSTRUCTIONS =
	"Jobs reads the User's recruiter mail, drafts replies and reads the job market. Start with get_me, then list_threads with view waiting: each thread's open Draft waits for the User's Approval. approve_draft sends mail as the User; check_draft shows the Draft checklist first. Tools act as the User the API Key belongs to.";

/** Every arguments object passes the SDK; the operation's own input parses it. */
const anyArguments = z.looseObject({});

/** The tool's answer schema: the operation's when it is an object, else `{ result }`. */
export function mcpOutputSchema(op: AnyOperation): z.ZodObject {
	return op.output instanceof z.ZodObject
		? op.output
		: z.object({ result: op.output });
}

function structured(
	op: AnyOperation,
	answer: unknown,
): Record<string, unknown> {
	if (op.output instanceof z.ZodObject && typeof answer === "object" && answer)
		return answer as Record<string, unknown>;
	return { result: answer };
}

function title(op: AnyOperation): string {
	const words = op.name.replaceAll("_", " ");
	return words.charAt(0).toUpperCase() + words.slice(1);
}

export function toolAnnotations(op: AnyOperation): ToolAnnotations {
	const read = op.scope === "read";
	return {
		title: title(op),
		readOnlyHint: read,
		...(read ? {} : { destructiveHint: op.annotations.destructive ?? false }),
		openWorldHint: op.annotations.openWorld ?? false,
	};
}

function description(op: AnyOperation): string {
	return op.description ? `${op.summary}\n\n${op.description}` : op.summary;
}

/** The tool as `tools/list` shows it: the registry's input and answer schemas. */
export function toolOf(op: AnyOperation): Tool {
	return {
		name: op.name,
		title: title(op),
		description: description(op),
		inputSchema: jsonSchemaOf(op.input, "input") as Tool["inputSchema"],
		outputSchema: jsonSchemaOf(
			mcpOutputSchema(op),
			"output",
		) as Tool["outputSchema"],
		annotations: toolAnnotations(op),
	};
}

/** The operations a caller may see: by Admin flag always, by scope for the list. */
export function toolsFor(caller: Pick<Caller, "scope" | "user">): {
	registered: AnyOperation[];
	listed: AnyOperation[];
} {
	const registered = operations().filter(
		(op) => !op.admin || caller.user.admin,
	);
	const listed = registered.filter(
		(op) => op.scope === "read" || caller.scope === "full",
	);
	return { registered, listed };
}

async function errorResult(
	err: unknown,
	request: Request,
): Promise<CallToolResult> {
	const envelope: unknown = await agentErrorResponse(err, request).json();
	return {
		isError: true,
		content: [{ type: "text", text: JSON.stringify(envelope) }],
	};
}

export function buildMcpServer(caller: Caller, request: Request): McpServer {
	const server = new McpServer(
		{ name: "jobs", version: serviceInfo().version },
		{ instructions: MCP_INSTRUCTIONS },
	);
	const { registered, listed } = toolsFor(caller);
	const ctx = operationContext(request, caller, pool.getDb());
	for (const op of registered)
		server.registerTool(
			op.name,
			{
				title: title(op),
				description: description(op),
				inputSchema: anyArguments,
				outputSchema: mcpOutputSchema(op),
				annotations: toolAnnotations(op),
			},
			async (args): Promise<CallToolResult> => {
				try {
					const answer = await callOperation(op, ctx, () => args);
					const content = structured(op, answer);
					return {
						structuredContent: content,
						content: [{ type: "text", text: JSON.stringify(content) }],
					};
				} catch (err) {
					return errorResult(err, request);
				}
			},
		);
	const tools = listed.map(toolOf);
	server.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools }));
	return server;
}

/** A JSON-RPC error answer with no request id. */
function jsonRpcError(
	status: number,
	code: number,
	message: string,
	headers?: HeadersInit,
): Response {
	return Response.json(
		{ jsonrpc: "2.0", error: { code, message }, id: null },
		{ status, headers },
	);
}

/**
 * The POST body, parsed once, size-bounded as the transport bounds it. A
 * JSON-RPC batch (an array) is refused: the rate limit counts one call per
 * HTTP request (api.rate-limit), and a batch of 100 messages would run 100
 * operations for one count. MCP 2025-06-18 and later dropped batching.
 */
async function singleMessage(
	request: Request,
): Promise<{ ok: true; body: unknown } | { ok: false; response: Response }> {
	const read = await readRequestBody(request);
	if (read.tooLarge)
		return {
			ok: false,
			response: jsonRpcError(
				413,
				-32000,
				requestBodyTooLargeMessage(DEFAULT_MAX_BODY),
			),
		};
	let body: unknown;
	try {
		body = JSON.parse(read.text);
	} catch {
		return {
			ok: false,
			response: jsonRpcError(400, -32700, "Parse error: Invalid JSON"),
		};
	}
	if (Array.isArray(body))
		return {
			ok: false,
			response: jsonRpcError(
				400,
				-32600,
				"Invalid Request: batches are not supported; send one message per request.",
			),
		};
	return { ok: true, body };
}

/** POST /api/mcp: the caller, the rate count, then one stateless MCP exchange of one message. */
export function handleMcp(request: Request): Promise<Response> {
	return agentApi(request, async (caller) => {
		const message = await singleMessage(request);
		if (!message.ok) return message.response;
		const server = buildMcpServer(caller, request);
		const transport = new WebStandardStreamableHTTPServerTransport({
			sessionIdGenerator: undefined,
			enableJsonResponse: true,
		});
		await server.connect(transport);
		try {
			return await transport.handleRequest(request, {
				parsedBody: message.body,
			});
		} finally {
			await server.close();
		}
	});
}

/** GET and DELETE /api/mcp: a stateless server has no stream and no session (405, as the transport spec allows). */
export function mcpMethodNotAllowed(): Response {
	return jsonRpcError(405, -32000, "Method not allowed: POST only.", {
		allow: "POST",
	});
}
