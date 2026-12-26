import { createFileRoute } from "@tanstack/react-router";
import { readQuery } from "@viktorbarzin/runtime";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";

import { appAuth } from "#/server/auth.server";
import { companies, roles } from "#/server/db/schema.server";
import { pool } from "#/server/db.server";

const query = z.object({
	limit: z.coerce.number().int().min(1).max(500).default(100),
});

/**
 * GET /api/roles for non-browser clients (bearer tokens; CLIs and agents
 * cannot call server functions): the shared catalogue of Roles, newest
 * first. Read-only; Roles hold no User's data.
 */
export const Route = createFileRoute("/api/roles")({
	server: {
		handlers: {
			GET: ({ request }) =>
				appAuth.handleApi(request, async () => {
					const { limit } = readQuery(request, query);
					const rows = await pool
						.getDb()
						.select({
							id: roles.id,
							company: companies.displayName,
							title: roles.title,
							location: roles.location,
							remotePolicy: roles.remotePolicy,
							level: roles.level,
							payMin: roles.payMin,
							payMax: roles.payMax,
							payCurrency: roles.payCurrency,
							applyUrl: roles.applyUrl,
							firstSeenAt: roles.firstSeenAt,
						})
						.from(roles)
						.innerJoin(companies, eq(companies.id, roles.companyId))
						.orderBy(desc(roles.firstSeenAt), desc(roles.id))
						.limit(limit);
					return Response.json({ roles: rows });
				}),
		},
	},
});
