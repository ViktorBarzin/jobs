import type { Browser, Locator, Page } from "@playwright/test";

import { app } from "../src/app.config";

const control = `http://127.0.0.1:${process.env.E2E_CONTROL_PORT}`;

/** POST to the stack's control API (e2e/stack.ts). */
export async function call<T = unknown>(
	path: string,
	body: Record<string, unknown> = {},
): Promise<T> {
	const res = await fetch(`${control}${path}`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	});
	if (!res.ok)
		throw new Error(`${path} answered ${res.status}: ${await res.text()}`);
	return (await res.json()) as T;
}

export async function addUser(
	username: string,
	groups: string[],
): Promise<void> {
	await call("/user", { username, groups });
}

export interface OnboardOptions {
	/** `own`: an encrypted LLM Key; `none`: the Inbox shows the "needs an LLM Key" message. */
	llm: "own" | "none";
	/** In the admins group: the Admin, on the house model. */
	admin?: boolean;
	/** An apiKey starting `fixture-refuse-` is refused by the fake LLM. */
	apiKey?: string;
}

/**
 * A User who finished sign-up: in the users (or admins) group, a Profile
 * with the privacy page accepted, and an LLM Key when asked. Returns the
 * User's `sub`.
 */
export async function onboardUser(
	username: string,
	options: OnboardOptions,
): Promise<string> {
	await addUser(username, [options.admin ? app.adminsGroup : app.usersGroup]);
	const { sub } = await call<{ sub: string }>("/onboard", {
		username,
		llm: options.llm,
		...(options.apiKey ? { apiKey: options.apiKey } : {}),
	});
	return sub;
}

/** Sends a pg-boss job through the stack and waits for it to settle. */
export async function runJob(
	name: string,
	data: Record<string, unknown> = {},
	options: { raw?: boolean } = {},
): Promise<{ id: string; state: "completed" | "failed"; output: unknown }> {
	return call("/job", { name, data, ...options });
}

/** Errors a page logs; a server-only module in the client bundle shows up here. */
export function collectErrors(page: Page): string[] {
	const errors: string[] = [];
	page.on("pageerror", (err) => errors.push(err.message));
	page.on("console", (msg) => {
		if (msg.type() === "error") errors.push(msg.text());
	});
	return errors;
}

/** A fresh browser context signed in as `username` through the mock provider. */
export async function signedInPage(
	browser: Browser,
	username: string,
	path = "/",
): Promise<Page> {
	const context = await browser.newContext();
	const page = await context.newPage();
	await call("/login-as", { username });
	await page.goto(`/api/auth/start?return=${encodeURIComponent(path)}`);
	return page;
}

/**
 * A main navigation item: the App shell's sidebar on a desk, its tab bar on
 * a phone. CSS hides the other one, and getByRole skips hidden elements.
 */
export function navLink(page: Page, label: string): Locator {
	return page
		.locator('[data-slot="sidebar-container"], [data-slot="tab-bar"]')
		.getByRole("link", { name: label, exact: true });
}
