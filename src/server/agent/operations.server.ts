/**
 * The operation registry (spec 003 `api.one-operation-set`,
 * contracts/operations.md): one list that the REST splat route, the MCP
 * route and the OpenAPI builder all read. Each unit owns its slice:
 * `ops/core` (MCP and REST), `ops/brief.ops` (Brief and Setup Interview),
 * `ops/api-keys.ops` (API Keys).
 */

import type { AnyOperation } from "./operation.server";
import { apiKeyOperations } from "./ops/api-keys.ops.server";
import { briefOperations } from "./ops/brief.ops.server";
import { coreOperations } from "./ops/core/index.server";

export function operations(): readonly AnyOperation[] {
	return [...coreOperations, ...briefOperations, ...apiKeyOperations];
}

/** Every operation of the contract table, by tool name. */
export const CONTRACT_OPERATIONS = [
	"get_me",
	"get_profile",
	"save_profile",
	"set_digest",
	"get_brief",
	"save_brief",
	"set_auto_probe",
	"get_interview",
	"start_interview",
	"answer_interview",
	"retry_interview",
	"save_interview",
	"abandon_interview",
	"get_llm_key",
	"save_llm_key",
	"delete_llm_key",
	"list_mailboxes",
	"connect_imap",
	"start_gmail_connect",
	"disconnect_mailbox",
	"start_history_scan",
	"list_threads",
	"get_thread",
	"check_draft",
	"approve_draft",
	"ignore_draft",
	"undo_draft",
	"cancel_auto_probe",
	"request_draft",
	"get_research",
	"request_research",
	"search_places",
	"list_roles",
	"list_source_notices",
	"add_company",
	"get_market",
	"list_api_keys",
	"revoke_api_key",
	"delete_account",
	"admin_usage",
	"admin_job_sources",
	"admin_run_source",
	"admin_sync_changedetection",
	"admin_rekey_credentials",
] as const;
export type ContractOperation = (typeof CONTRACT_OPERATIONS)[number];

/**
 * Web server functions with no operation, by design (contracts/operations.md
 * "Web only"); the parity test allows exactly these.
 */
export const WEB_ONLY = [
	"createApiKey",
	"acceptPrivacy",
	"getAccessStatus",
	"recheckAccess",
	"getShellStatus",
	"getAdminOverview",
	"getTelemetrySettings",
	"getMyFloor",
] as const;
