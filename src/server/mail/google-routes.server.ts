/**
 * The handlers behind `GET /api/mailboxes/google/start` and `/callback`
 * (contracts/api-routes.md). Both are browser navigations, so every answer
 * is a redirect or a small page, never a JSON envelope: a signed-out
 * visitor goes to sign-in, an outsider gets a 403 page.
 */
import { ApiError } from "@viktorbarzin/runtime";
import { z } from "zod";

import { appAuth } from "../auth.server";
import { pool } from "../db.server";
import { googleOAuth, publicBaseUrl } from "../env.server";
import { externals } from "../externals/index.server";
import { webJobs } from "../jobs/send.server";
import { gmailConnectOpen, requireUserSub } from "../me.server";
import {
	beginGoogleConnect,
	CALLBACK_PATH,
	finishGoogleConnect,
	SETTINGS_PATH,
	settingsUrl,
} from "./google-connect.server";
import type { HistoryMonths } from "./mailboxes.server";

const startQuery = z.object({
	historyMonths: z
		.enum(["0", "1", "3", "6", "12"])
		.default("3")
		.transform((v) => Number(v) as HistoryMonths),
});

const callbackQuery = z.object({
	state: z.string().min(1).max(64),
	code: z.string().min(1).max(2048).optional(),
	error: z.string().min(1).max(200).optional(),
});

function redirect(location: string): Response {
	return new Response(null, { status: 302, headers: { location } });
}

function page(status: number, title: string, text: string): Response {
	const html = (s: string) =>
		s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${html(title)}</title></head><body style="font-family:sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem"><h1>${html(title)}</h1><p>${html(text)}</p><p><a href="${SETTINGS_PATH}">Back to Mailboxes</a></p></body></html>`,
		{ status, headers: { "content-type": "text/html; charset=utf-8" } },
	);
}

function redirectUri(request: Request): string {
	const base = publicBaseUrl() ?? new URL(request.url).origin;
	return `${base}${CALLBACK_PATH}`;
}

function query(request: Request): Record<string, string> {
	return Object.fromEntries(new URL(request.url).searchParams);
}

/** The caller's sub, or the Response for a visitor who may not connect a mailbox. */
async function caller(request: Request): Promise<string | Response> {
	try {
		return (await requireUserSub(request)).sub;
	} catch (err) {
		if (err instanceof ApiError && err.status === 401)
			return redirect(appAuth.signInUrl(SETTINGS_PATH));
		if (err instanceof ApiError)
			return page(err.status, "Not allowed", err.message);
		throw err;
	}
}

export async function handleGoogleStart(request: Request): Promise<Response> {
	const sub = await caller(request);
	if (sub instanceof Response) return sub;
	const parsed = startQuery.safeParse(query(request));
	if (!parsed.success)
		return page(
			422,
			"Invalid History Scan range",
			"Choose 1, 3, 6 or 12 months, or no History Scan.",
		);
	const oauth = googleOAuth();
	const db = pool.getDb();
	if (oauth === null || !(await gmailConnectOpen(db)))
		return redirect(settingsUrl("closed"));
	const location = await beginGoogleConnect(db, {
		sub,
		historyMonths: parsed.data.historyMonths,
		clientId: oauth.clientId,
		redirectUri: redirectUri(request),
		now: externals(db).clock.now(),
	});
	return redirect(location);
}

export async function handleGoogleCallback(
	request: Request,
): Promise<Response> {
	const sub = await caller(request);
	if (sub instanceof Response) return sub;
	const parsed = callbackQuery.safeParse(query(request));
	if (!parsed.success)
		return page(
			400,
			"Gmail connect failed",
			"This link is not a Google answer Jobs asked for. Start again from Mailboxes.",
		);
	const db = pool.getDb();
	const result = await finishGoogleConnect(
		{ db, externals: externals(db), jobs: webJobs },
		sub,
		{
			state: parsed.data.state,
			code: parsed.data.code ?? null,
			error: parsed.data.error ?? null,
		},
		redirectUri(request),
	);
	if (result.kind === "bad_state")
		return page(
			400,
			"Gmail connect expired",
			"This Google answer is unknown, belongs to another sign-in, or is older than 10 minutes. Start again from Mailboxes.",
		);
	return redirect(settingsUrl(result.outcome));
}
