/**
 * The core operations (spec 003 contracts/operations.md): Profile, Digest,
 * LLM Key, mailboxes, Inbox and Drafts, Company Research, Roles, Market,
 * account deletion and the Admin's. Owned by the MCP and REST unit.
 */
import type { AnyOperation } from "../../operation.server";
import { accountOperations } from "./account.ops.server";
import { adminOperations } from "./admin.ops.server";
import { inboxOperations } from "./inbox.ops.server";
import { mailboxOperations } from "./mailboxes.ops.server";
import { roleOperations } from "./roles.ops.server";

export const coreOperations: readonly AnyOperation[] = [
	...accountOperations,
	...mailboxOperations,
	...inboxOperations,
	...roleOperations,
	...adminOperations,
];
