/**
 * Me, Profile, Digest, LLM Key and account deletion (spec 003
 * contracts/operations.md). Each `run` calls the `*.server.ts` function its
 * web server function calls, with the caller's `sub`.
 */
import { z } from "zod";

import { DELETE_CONFIRMATION } from "../../../account/account.functions";
import { deleteAccountData } from "../../../account/account.server";
import { externals } from "../../../externals/index.server";
import { loadMe, type Me } from "../../../me.server";
import {
	deleteLlmKey,
	getLlmKey,
	type LlmKeySummary,
	type SaveLlmKeyResult,
	saveLlmKey,
} from "../../../profile/llm-key.server";
import {
	getOrCreateProfile,
	type Profile,
	recordDevMember,
	type SavedProfile,
	saveProfile,
	setDigest,
} from "../../../profile/profile.server";
import { llmKeyInput, profileInput } from "../../../profile/schemas";
import { defineOperation } from "../../operation.server";
import {
	answerOf,
	deletedAnswer,
	llmKeyAnswer,
	meAnswer,
	okAnswer,
	profileAnswer,
	savedProfileAnswer,
	saveLlmKeyAnswer,
} from "./answers.server";

const none = z.object({});

export const getMeOperation = defineOperation({
	name: "get_me",
	method: "GET",
	path: "/me",
	scope: "read",
	summary:
		"Who the caller is: username, Admin or not, Profile and privacy state, LLM and mailbox count.",
	webFunction: "getMe",
	annotations: {},
	input: none,
	output: answerOf<Me>()(meAnswer),
	run: (ctx) => loadMe(ctx.db, ctx.caller.user),
});

export const getProfileOperation = defineOperation({
	name: "get_profile",
	method: "GET",
	path: "/profile",
	scope: "read",
	summary:
		"The Profile: level, current pay, Floor, target locations, stack, Probe Reply template, Probe Topics, Digest and time zone.",
	description:
		"The Floor is private: it is shown only to its own User and never sent to a recruiter.",
	webFunction: "getProfile",
	annotations: {},
	input: none,
	output: answerOf<Profile>()(profileAnswer),
	run: async (ctx) => {
		await recordDevMember(ctx.db, ctx.caller.user, ctx.clock.now());
		return getOrCreateProfile(ctx.db, ctx.caller.sub);
	},
});

/**
 * The Profile input, refusing the old `targetLocations` field with a 400
 * that names `targetPlaces`, so a client written against it learns the
 * new field instead of having its locations dropped as an unknown key.
 */
const saveProfileInput = profileInput.extend({
	targetLocations: z
		.never({
			error:
				"is no longer accepted: send targetPlaces, Place ids from search_places",
		})
		.optional(),
});

export const saveProfileOperation = defineOperation({
	name: "save_profile",
	method: "PUT",
	path: "/profile",
	scope: "full",
	summary:
		'Save the whole Profile; missingTopics is ["topics"] when the Probe Reply template has no {topics} placeholder.',
	description:
		"targetPlaces takes Place ids from search_places, or the Places get_profile returns (at most 10); omitted keeps the stored ones. probeTopics sets what the Probe Reply asks about; omitted keeps the stored ones. An own line that states a money amount or a number near the User's pay or Floor is refused with ok: false, and nothing is saved.",
	webFunction: "saveProfile",
	annotations: {},
	input: saveProfileInput,
	output: answerOf<SavedProfile>()(savedProfileAnswer),
	run: (ctx, input) => saveProfile(ctx.db, ctx.caller.sub, input),
});

export const setDigestOperation = defineOperation({
	name: "set_digest",
	method: "PUT",
	path: "/digest",
	scope: "full",
	summary: "Switch the daily Digest mail on or off.",
	webFunction: "setDigest",
	annotations: {},
	input: z.object({ enabled: z.boolean() }),
	output: okAnswer,
	run: (ctx, input) => setDigest(ctx.db, ctx.caller.sub, input.enabled),
});

export const getLlmKeyOperation = defineOperation({
	name: "get_llm_key",
	method: "GET",
	path: "/llm-key",
	scope: "read",
	summary:
		"The LLM Key's kind, base URL, model and last error, never the key; null when there is none.",
	webFunction: "getLlmKey",
	annotations: {},
	input: none,
	output: answerOf<LlmKeySummary | null>()(llmKeyAnswer),
	run: async (ctx) => {
		await recordDevMember(ctx.db, ctx.caller.user, ctx.clock.now());
		return getLlmKey(ctx.db, ctx.caller.sub);
	},
});

/**
 * `llmKeyInput` is a union on `kind`; an operation input is one object, so
 * this is its fields side by side, and `run` parses the web's own schema.
 */
const saveLlmKeyInput = z.object({
	kind: z.enum(["openai_compatible", "anthropic"]),
	baseUrl: z
		.string()
		.max(500)
		.optional()
		.describe("Needed for openai_compatible; not used for anthropic."),
	apiKey: z.string().max(1_000),
	model: z.string().max(200),
});

export const saveLlmKeyOperation = defineOperation({
	name: "save_llm_key",
	method: "PUT",
	path: "/llm-key",
	scope: "full",
	summary:
		"Check the LLM Key with one test call, then store it encrypted; the Admin has none.",
	webFunction: "saveLlmKey",
	annotations: {},
	input: saveLlmKeyInput,
	output: answerOf<SaveLlmKeyResult>()(saveLlmKeyAnswer),
	run: (ctx, input) => {
		const world = externals(ctx.db);
		return saveLlmKey(
			ctx.db,
			{ llm: world.llm, now: () => ctx.clock.now() },
			{ sub: ctx.caller.sub, admin: ctx.caller.user.admin },
			llmKeyInput.parse(input),
		);
	},
});

export const deleteLlmKeyOperation = defineOperation({
	name: "delete_llm_key",
	method: "DELETE",
	path: "/llm-key",
	scope: "full",
	summary:
		"Delete the LLM Key; Jobs stops reading mail until a new one is saved.",
	webFunction: "deleteLlmKey",
	annotations: { destructive: true },
	input: none,
	output: okAnswer,
	run: (ctx) => deleteLlmKey(ctx.db, ctx.caller.sub),
});

export const deleteAccountOperation = defineOperation({
	name: "delete_account",
	method: "DELETE",
	path: "/account",
	scope: "full",
	summary:
		'Delete the account and every row of the User; needs { "confirm": "delete my account" }.',
	description:
		"Gmail access is revoked. Comp Points stay in the Market with no link to the User. API Keys go too, so this key stops working.",
	webFunction: "deleteAccount",
	annotations: { destructive: true },
	input: z.object({ confirm: z.literal(DELETE_CONFIRMATION) }),
	output: deletedAnswer,
	run: async (ctx) => {
		await deleteAccountData(ctx.db, externals(ctx.db).google, ctx.caller.sub);
		return { deleted: true } as const;
	},
});

export const accountOperations = [
	getMeOperation,
	getProfileOperation,
	saveProfileOperation,
	setDigestOperation,
	getLlmKeyOperation,
	saveLlmKeyOperation,
	deleteLlmKeyOperation,
	deleteAccountOperation,
] as const;
