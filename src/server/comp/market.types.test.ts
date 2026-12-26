/**
 * `access.own-data-only` by type (Quickstart Q9, US3 scenario 4): nothing
 * `getMarket` returns has a field of `recruiter_threads`, `thread_messages`
 * or a User's `sub`. `level` and `location` are the Market Bucket's own
 * grouping, which the thread table happens to share, so they are allowed.
 * `bun run typecheck` fails when a forbidden field appears; the test
 * records that the check ran.
 */
import { expect, test } from "bun:test";

import type { MarketBucketView } from "#/lib/market";
import type { RecruiterThread, ThreadMessage } from "../db/schema.server";
import type { getMarket } from "./market.functions";

/** Every property name at any depth, through arrays. */
type DeepKeys<T> = T extends readonly (infer U)[]
	? DeepKeys<U>
	: T extends object
		? { [K in keyof T]-?: K | DeepKeys<T[K]> }[keyof T]
		: never;

type Forbidden =
	| Exclude<keyof RecruiterThread | keyof ThreadMessage, keyof MarketBucketView>
	| "userSub"
	| "user_sub"
	| "sub";

type Returned = Awaited<ReturnType<typeof getMarket>>;
type Leaked = Extract<DeepKeys<Returned>, Forbidden>;

test("access.own-data-only: the getMarket return type has no recruiter_threads, thread_messages or user_sub field", () => {
	const noLeak: [Leaked] extends [never] ? true : Leaked = true;
	expect(noLeak).toBe(true);
});

test("the check sees a nested forbidden field (control)", () => {
	type Bad = { buckets: { points: number; recruiterEmail: string }[] };
	const found: Extract<DeepKeys<Bad>, Forbidden> = "recruiterEmail";
	expect(found).toBe("recruiterEmail");
});

test("the return type is the Market page, not a widened type", () => {
	const keys: DeepKeys<Returned>[] = [
		"buckets",
		"hidden",
		"hiddenSingleUser",
		"points",
	];
	expect(keys).toHaveLength(4);
});
