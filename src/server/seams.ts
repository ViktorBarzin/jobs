/**
 * Seams between units, by dependency injection: feature code takes these
 * types, and only the worker's registry (jobs/registry.server.ts) and
 * `externals()` import the code that fills them. Types only.
 */
import type { MarketBucketView } from "#/lib/market";
import type { StatedPay } from "#/lib/pay";
import type { Db, Tx } from "./db.server";
import type { Externals } from "./externals/index.server";
import type { Clock } from "./externals/types";
import type { JobSender } from "./jobs/send.server";

export interface CompPointInput {
	userSub: string;
	companyId: number;
	/** A level slug, or null when unknown. */
	level: string | null;
	/** `unspecified` when unknown. */
	locationBucket: string;
	pay: StatedPay;
	/** YYYY-MM-DD: the recruiter message's date, also the FX date. */
	observedOn: string;
}

/** Comp Points from recruiter mail (research R9); owned by src/server/comp. */
export interface CompSeam {
	/**
	 * Records the stated pay as a Comp Point and the User's sighting, inside
	 * the caller's transaction. Null when the pay names no amount.
	 */
	recordFromStatedPay(
		tx: Tx,
		input: CompPointInput,
	): Promise<{ compPointId: string } | null>;
}

/** The Market Buckets Jobs shows for one company; owned by src/server/comp. */
export interface MarketSeam {
	bucketsForCompany(
		db: Db | Tx,
		companyId: number,
	): Promise<MarketBucketView[]>;
}

/** One Role in the Digest. */
export interface RoleDigestItem {
	id: number;
	company: string;
	title: string;
	location: string;
	level: string;
	/** "£120k to £140k", or null when the Role states no pay. */
	pay: string | null;
	applyUrl: string;
	firstSeenAt: Date;
}

/** Roles for the Digest; owned by src/server/sources. */
export interface RolesSeam {
	/** Roles first seen after `since` that pass the User's Roles filter, ranked, at most `limit`. */
	newMatchingRoles(
		db: Db | Tx,
		userSub: string,
		since: Date,
		limit: number,
	): Promise<RoleDigestItem[]>;
}

/** What every worker handler gets. */
export interface WorkerDeps {
	db: Db;
	send: JobSender;
	externals: Externals;
	comp: CompSeam;
	market: MarketSeam;
	roles: RolesSeam;
	clock: Clock;
}
