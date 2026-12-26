/**
 * recruiter-responder's triage verdict (`triage_logs.verdict`, legacy
 * `triage.py`) to the fields of a migrated Recruiter Thread (research R8).
 * Pure: the import reads the staging rows and calls these.
 */
import { z } from "zod";

import { isLevelSlug, type LevelSlug, mapLevel } from "#/lib/levels";
import { locationBucket } from "#/lib/location";
import type { StatedPay } from "#/lib/pay";
import type { RecruiterKind, RemotePolicy } from "../db/schema.server";

const text = z
	.string()
	.nullish()
	.transform((value) => {
		const trimmed = value?.trim();
		return trimmed ? trimmed : null;
	});

/**
 * The verdict fields the import reads. The legacy model wrote free JSON, so
 * every field is optional and a wrong type reads as absent.
 */
export const legacyVerdict = z.object({
	is_recruiter: z.unknown(),
	recruiter_type: text.catch(null),
	recruiter_name: text.catch(null),
	company: text.catch(null),
	role_title: text.catch(null),
	role_seniority: text.catch(null),
	salary_hint: text.catch(null),
	location_hint: text.catch(null),
	tech_stack: z
		.union([z.array(z.unknown()), z.string()])
		.nullish()
		.catch(null),
	one_line_summary: text.catch(null),
});
export type LegacyVerdict = z.infer<typeof legacyVerdict>;

/** True only for a verdict that says recruiter outreach; the legacy JSON may hold a string. */
export function isRecruiterVerdict(raw: unknown): boolean {
	const parsed = legacyVerdict.safeParse(raw);
	if (!parsed.success) return false;
	const flag = parsed.data.is_recruiter;
	return flag === true || flag === "true";
}

/** Legacy `role_seniority` (junior, mid, senior, staff, principal) to a canonical level. */
export function levelFromSeniority(seniority: string | null): LevelSlug | null {
	if (!seniority) return null;
	const value = seniority.toLowerCase().replace(/[\s-]+/g, "_");
	if (value === "junior") return "entry";
	if (isLevelSlug(value)) return value;
	const match = mapLevel(seniority);
	return match.confidence === 1 ? match.slug : null;
}

/** `in-house` is in-house; agency, LinkedIn InMail and the rest are agencies. */
export function recruiterKind(type: string | null): RecruiterKind {
	const value = (type ?? "").toLowerCase().replace(/[\s-]+/g, "_");
	return value === "in_house" ? "in_house" : "agency";
}

/** The remote policy a free-text location names, if any. */
export function remotePolicyOf(location: string | null): RemotePolicy | null {
	if (!location) return null;
	const value = location.toLowerCase();
	if (/\bhybrid\b/.test(value)) return "hybrid";
	if (/\bremote\b/.test(value)) return "remote";
	if (/\b(on-?site|in[- ]office)\b/.test(value)) return "onsite";
	return null;
}

/** `tech_stack` as a list or the older comma-joined string. */
export function stackOf(raw: LegacyVerdict["tech_stack"]): string[] {
	const items =
		typeof raw === "string"
			? raw.split(/[,/&]/)
			: (raw ?? []).map((item) => String(item));
	const seen = new Set<string>();
	const out: string[] = [];
	for (const item of items) {
		const value = item.trim();
		if (!value || seen.has(value.toLowerCase())) continue;
		seen.add(value.toLowerCase());
		out.push(value.slice(0, 100));
		if (out.length === 30) break;
	}
	return out;
}

/** The thread's extracted fields, from its newest recruiter verdict. */
export interface ThreadFields {
	recruiterName: string | null;
	recruiterKind: RecruiterKind;
	companyName: string | null;
	roleTitle: string | null;
	level: LevelSlug | null;
	location: string | null;
	locationBucket: string | null;
	remotePolicy: RemotePolicy | null;
	stack: string[];
	/** `salary_hint` kept as text only: no amounts are derived from it (R8). */
	statedPay: StatedPay | null;
	summary: string | null;
}

export function threadFields(raw: unknown): ThreadFields {
	const parsed = legacyVerdict.safeParse(raw);
	const v: LegacyVerdict = parsed.success
		? parsed.data
		: legacyVerdict.parse({});
	return {
		recruiterName: v.recruiter_name,
		recruiterKind: recruiterKind(v.recruiter_type),
		companyName: v.company,
		roleTitle: v.role_title,
		level: levelFromSeniority(v.role_seniority),
		location: v.location_hint,
		locationBucket: v.location_hint
			? locationBucket(v.location_hint, remotePolicyOf(v.location_hint))
			: null,
		remotePolicy: remotePolicyOf(v.location_hint),
		stack: stackOf(v.tech_stack),
		statedPay: v.salary_hint
			? {
					currency: null,
					base: null,
					bonus: null,
					equity: null,
					total: null,
					text: v.salary_hint,
				}
			: null,
		summary: v.one_line_summary,
	};
}

/**
 * Legacy `mailbox_source` to the Admin's address: `me` and `spam` are the
 * homelab mailboxes, `backtest:uid=N` was a replay of vbarzin@gmail.com.
 */
export function addressForSource(source: string): string | null {
	if (source === "me") return "me@viktorbarzin.me";
	if (source === "spam") return "spam@viktorbarzin.me";
	if (source.startsWith("backtest:")) return "vbarzin@gmail.com";
	return null;
}

/** The Admin's mailboxes the import makes sure exist (R8, `migrate.no-admin-backlog`). */
export const ADMIN_MAILBOXES = [
	{ address: "me@viktorbarzin.me", kind: "imap" },
	{ address: "spam@viktorbarzin.me", kind: "imap" },
	{ address: "vbarzin@gmail.com", kind: "gmail" },
] as const;
