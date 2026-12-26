/**
 * Server functions for the pages that deal with access: who is signed in,
 * the sign-in and sign-out links, the privacy guard, and the pending and
 * admin pages. Sign-up is open (`access.open-signup`): there is no approval
 * page.
 * Admin authorization is checked inside each admin operation
 * (@viktorbarzin/auth), never by the page or the ingress.
 */
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import type { AccessStatus } from "@viktorbarzin/auth";
import { ApiError } from "@viktorbarzin/runtime";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { appAuth } from "./auth.server";
import { profiles } from "./db/schema.server";
import { pool } from "./db.server";
import { isCloud, realtimeEnabled } from "./env.server";
import { subOf } from "./me.server";

/** What a page needs to know about the caller and the app's mode. */
export interface PageAccess extends AccessStatus {
	/** On Cloud: the edge signs people in, and there are no access requests. */
	cloud: boolean;
	/** Live updates over SSE; off when the connection budget is too small, and the UI refetches instead. */
	realtime: boolean;
	/** Sign in, then come back to the page that asked. */
	signInUrl: string;
	/** Sign out, then land on the page that asked; null when sign-out is not a link. */
	signOutUrl: string | null;
}

/** Who is signed in, whether they may use the app yet, and the links to sign in or out. */
export const getAccessStatus = createServerFn({ method: "GET" })
	.validator(z.object({ returnTo: z.string().max(2048) }))
	.handler(
		async ({ data }): Promise<PageAccess> => ({
			...(await appAuth.accessStatus(getRequest())),
			cloud: isCloud(),
			realtime: realtimeEnabled(),
			signInUrl: appAuth.signInUrl(data.returnTo),
			signOutUrl: appAuth.signOutUrl(data.returnTo),
		}),
	);

/** Ask Authentik again now (the pending page's "Check again"). */
export const recheckAccess = createServerFn({ method: "POST" }).handler(
	(): Promise<AccessStatus> =>
		appAuth.accessStatus(getRequest(), { recheck: true }),
);

async function requireSignedIn() {
	const user = await appAuth.resolveUser(getRequest());
	if (!user) throw new ApiError(401, "unauthorized", "not signed in");
	return user;
}

/** What the app shell and its route guard need: access, plus whether the privacy page was accepted. */
export interface ShellStatus extends PageAccess {
	/** Signed in, a member, and `profiles.privacy_accepted_at` is set (`access.privacy-page`). */
	privacyAccepted: boolean;
}

export const getShellStatus = createServerFn({ method: "GET" })
	.validator(z.object({ returnTo: z.string().max(2048) }))
	.handler(async ({ data }): Promise<ShellStatus> => {
		const request = getRequest();
		const status = await appAuth.accessStatus(request);
		let privacyAccepted = false;
		if (status.signedIn && status.member) {
			const user = await appAuth.resolveUser(request);
			if (user) {
				const [profile] = await pool
					.getDb()
					.select({ at: profiles.privacyAcceptedAt })
					.from(profiles)
					.where(eq(profiles.userSub, subOf(user)));
				privacyAccepted = Boolean(profile?.at);
			}
		}
		return {
			...status,
			cloud: isCloud(),
			realtime: realtimeEnabled(),
			signInUrl: appAuth.signInUrl(data.returnTo),
			signOutUrl: appAuth.signOutUrl(data.returnTo),
			privacyAccepted,
		};
	});

/** The admin pages' guard. Admins only: the Admin, or the Project owner on Cloud. */
export const getAdminOverview = createServerFn({ method: "GET" }).handler(
	async (): Promise<{ username: string }> => {
		const user = await requireSignedIn();
		await appAuth.requireAdmin(user);
		return { username: user.username };
	},
);
