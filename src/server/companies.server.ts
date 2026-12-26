/**
 * Companies are shared and matched by slug. The slug is legacy job-hunter's
 * `normalise_company_slug`: lower case, every run of other characters one
 * dash, no dash at either end ("Jane Street" is `jane-street`).
 */
import { eq } from "drizzle-orm";

import { type Company, companies } from "./db/schema.server";
import type { Db, Tx } from "./db.server";

const MAX_SLUG = 200;

/** The slug for a company name; "" when the name has no letters or digits. */
export function companySlug(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, MAX_SLUG)
		.replace(/-+$/g, "");
}

/**
 * The company with this name's slug, created when there is none. Safe
 * under concurrency (insert on conflict, then read). Null for a name with
 * no slug.
 */
export async function findOrCreateCompany(
	tx: Db | Tx,
	displayName: string,
	addedBySub: string | null = null,
): Promise<Company | null> {
	const name = displayName.trim();
	const slug = companySlug(name);
	if (!slug) return null;
	const [created] = await tx
		.insert(companies)
		.values({ slug, displayName: name.slice(0, 200), addedBySub })
		.onConflictDoNothing({ target: companies.slug })
		.returning();
	if (created) return created;
	const [existing] = await tx
		.select()
		.from(companies)
		.where(eq(companies.slug, slug));
	return existing ?? null;
}
