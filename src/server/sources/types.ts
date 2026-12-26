/**
 * What the Job Source parsers produce, before the database: a Role or a
 * Comp Point named by its company, ready to upsert (store.server.ts).
 */
import type { RemotePolicy } from "../db/schema.server";

/** The Job Sources that produce Roles. */
export type RoleSourceSlug =
	| "greenhouse"
	| "lever"
	| "ashby"
	| "hn"
	| "linkedin_guest"
	| "changedetection";

export interface ScrapedRole {
	/** Unique per Job Source: `roles (job_source_id, external_id)`. */
	externalId: string;
	/** The company as the source names it; matched to `companies` by slug. */
	companyName: string;
	title: string;
	location: string | null;
	remotePolicy: RemotePolicy | null;
	postedAt: Date | null;
	applyUrl: string;
	description: string | null;
	payMin: number | null;
	payMax: number | null;
	/** ISO 4217, upper case. */
	payCurrency: string | null;
}

export interface Range {
	min: number | null;
	max: number | null;
}

/** A Job Source Comp Point, upserted on `(job_source_id, external_key)`. */
export interface ScrapedCompPoint {
	externalKey: string;
	companyName: string;
	/** A level slug from the level mapper. */
	level: string | null;
	locationBucket: string;
	currency: string;
	base: Range | null;
	total: Range | null;
}

/** Parses a date string; null when absent or unreadable (dateutil `isoparse`). */
export function parseDate(value: unknown): Date | null {
	if (typeof value !== "string" || value === "") return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date;
}

/** A finite number from a JSON value, else null. */
export function toNumber(value: unknown): number | null {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim() !== "") {
		const n = Number(value);
		return Number.isFinite(n) ? n : null;
	}
	return null;
}

/** A string field, or null. */
export function str(value: unknown): string | null {
	return typeof value === "string" ? value : null;
}

/** A plain object, or an empty one. */
export function obj(value: unknown): Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value)
		? (value as Record<string, unknown>)
		: {};
}

/** An array, or an empty one. */
export function arr(value: unknown): unknown[] {
	return Array.isArray(value) ? value : [];
}
