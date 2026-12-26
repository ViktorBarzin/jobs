/**
 * How the Roles and Job Sources screens name things: Job Sources by their
 * public names, pay as "£182k to £240k" in GBP (the stated currency beside
 * it when it differs), and age as "3h" or "2d". Client-safe.
 */
import { formatRange } from "#/lib/pay";

/** The slice of a Role's pay these screens read (RolePay in roles.server.ts). */
export interface PayView {
	min: number | null;
	max: number | null;
	currency: string;
	gbpMin: number | null;
	gbpMax: number | null;
}

const SOURCE_NAMES: Readonly<Record<string, string>> = {
	greenhouse: "Greenhouse",
	lever: "Lever",
	ashby: "Ashby",
	hn: "HN Who's Hiring",
	linkedin_guest: "LinkedIn",
	changedetection: "Careers page",
	levels_fyi: "levels.fyi",
	uk_robert_walters: "Robert Walters survey",
	uk_hays: "Hays survey",
	recruiter_mail: "Recruiter mail",
};

export function sourceName(slug: string): string {
	return SOURCE_NAMES[slug] ?? slug;
}

export interface PayText {
	/** "£120k to £140k" in GBP, or in the stated currency when there is no rate. */
	main: string;
	/** "$150k to $175k" when the Role states another currency and GBP is shown. */
	stated: string | null;
}

export function payText(pay: PayView | null): PayText | null {
	if (!pay) return null;
	const stated = formatRange({ min: pay.min, max: pay.max }, pay.currency);
	if (pay.currency === "GBP")
		return stated ? { main: stated, stated: null } : null;
	const gbp = formatRange({ min: pay.gbpMin, max: pay.gbpMax }, "GBP");
	if (gbp) return { main: gbp, stated };
	return stated ? { main: stated, stated: null } : null;
}

/** "8m", "3h", "2d", "5w": time since `then`. */
export function ageText(then: Date, now: Date): string {
	const minutes = Math.max(
		0,
		Math.floor((now.getTime() - then.getTime()) / 60_000),
	);
	if (minutes < 60) return `${minutes}m`;
	const hours = Math.floor(minutes / 60);
	if (hours < 24) return `${hours}h`;
	const days = Math.floor(hours / 24);
	if (days < 14) return `${days}d`;
	return `${Math.floor(days / 7)}w`;
}

export function remoteText(policy: string | null): string {
	if (policy === "remote") return "Remote";
	if (policy === "hybrid") return "Hybrid";
	if (policy === "onsite") return "On-site";
	return "Not stated";
}

/** "15 Nov": the day a Job Source became blocked. */
export function shortDate(date: Date): string {
	return date.toLocaleDateString("en-GB", {
		day: "numeric",
		month: "short",
		timeZone: "Europe/London",
	});
}
