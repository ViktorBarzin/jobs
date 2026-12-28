/**
 * How many Roles get a Place (`jobs.place-match`), for tuning the matcher:
 *
 *   bun scripts/places/coverage.ts <database url> <locations file> [top]
 *
 * The database must hold the Places (migrated); the locations file is the
 * output of, read only against production:
 *   select coalesce(remote_policy,'-'), count(*), replace(location,'|','/')
 *   from roles group by 1, 3 order by 2 desc
 * one `policy|count|location` row a line. Prints the share of Roles with a
 * Place and the most common locations with none.
 */
import { readFileSync } from "node:fs";
import { drizzle } from "drizzle-orm/bun-sql";

import * as schema from "#/server/db/schema.server";
import type { Db } from "#/server/db.server";
import { matchPlaces } from "#/server/places/match";
import { loadPlaceIndex } from "#/server/places/match.server";

const [url, file, top = "40"] = process.argv.slice(2);
if (!url || !file) {
	console.error("usage: bun scripts/places/coverage.ts <db url> <file> [top]");
	process.exit(2);
}
const client = new Bun.SQL(url, { max: 1 });
const db: Db = drizzle({ client, schema });
const index = await loadPlaceIndex(db);
await client.close();

let roles = 0;
let matched = 0;
const unmatched: [string, number][] = [];
const show = process.env.SHOW === "1";
for (const line of readFileSync(file, "utf8").split("\n")) {
	const [policy = "-", count = "0", ...rest] = line.split("|");
	const n = Number(count);
	if (!Number.isFinite(n) || n === 0) continue;
	const location = rest.join("|");
	const ids = matchPlaces(index, location, policy === "-" ? null : policy);
	roles += n;
	if (ids.length > 0) matched += n;
	else unmatched.push([`${policy}|${location}`, n]);
	if (show) console.log(`${n}\t${policy}\t${location}\t${ids.join(" ")}`);
}
console.log(
	JSON.stringify({
		roles,
		matched,
		share: Math.round((1000 * matched) / roles) / 10,
	}),
);
for (const [location, n] of unmatched.slice(0, Number(top)))
	console.log(`${n}\t${location}`);
