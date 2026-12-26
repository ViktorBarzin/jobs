/**
 * RolesSeam for the Digest: Roles first seen since the last Digest that
 * pass the User's Roles filter (their target locations plus remote Roles),
 * ranked as the Roles screen ranks them.
 */
import { formatRange } from "#/lib/pay";
import { loadRankProfile, queryRoles } from "../roles/roles.server";
import type { RolesSeam } from "../seams";

export function createRolesSeam(): RolesSeam {
	return {
		async newMatchingRoles(db, userSub, since, limit) {
			const profile = await loadRankProfile(db, userSub);
			const { rows } = await queryRoles(
				db,
				profile,
				{ since },
				{ offset: 0, limit },
			);
			return rows.map((role) => ({
				id: role.id,
				company: role.company,
				title: role.title,
				location: role.location,
				level: role.level,
				pay: role.pay
					? formatRange(
							{ min: role.pay.min, max: role.pay.max },
							role.pay.currency,
						)
					: null,
				applyUrl: role.applyUrl,
				firstSeenAt: role.firstSeenAt,
			}));
		},
	};
}
