/**
 * One operation call, the same for REST and MCP (spec 003
 * `api.one-operation-set`): the caller's scope and Admin checks, the
 * entry's zod input, `run`, and the answer as the JSON its output schema
 * describes. A ZodError from the input is a 400 `validation_error`
 * (caller.server.ts); an answer outside its schema is a logged 500, never
 * a 400.
 */
import { type CallerAuth, requireOperationAccess } from "../../caller.server";
import type { AnyOperation, OperationContext } from "../../operation.server";

/** The answer as sent: JSON (Dates become ISO strings), parsed by the output schema, so no field beyond it leaves. */
export function answerJson(op: AnyOperation, result: unknown): unknown {
	const parsed = op.output.safeParse(JSON.parse(JSON.stringify(result)));
	if (!parsed.success)
		throw new Error(
			`${op.name} answered outside its output schema: ${parsed.error.issues
				.map((issue) => `${issue.path.join(".")}: ${issue.message}`)
				.join("; ")}`,
		);
	return parsed.data;
}

/**
 * Checks access before it reads the input, so a Read only key gets 403
 * `read_only_key` on a write whatever its body holds.
 */
export async function callOperation(
	op: AnyOperation,
	ctx: OperationContext,
	readInput: () => unknown,
	auth?: CallerAuth,
): Promise<unknown> {
	await requireOperationAccess(ctx.caller, op, auth);
	const parsed = op.input.parse(await readInput());
	return answerJson(op, await op.run(ctx, parsed));
}
