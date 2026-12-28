/**
 * Every queue's handler, from one factory per unit. The `Handlers<QueueName>`
 * type proves each queue has exactly one. The only place, with
 * `externals()`, that imports the units' worker code.
 */
import { createApiKeyHandlers } from "../agent/handlers.server";
import { createCompSeam, createMarketSeam } from "../comp/seam.server";
import { createDigestHandlers } from "../digest/handlers.server";
import { createAutoProbeHandlers } from "../drafts/auto-probe.server";
import { createDraftsHandlers } from "../drafts/handlers.server";
import { createInterviewHandlers } from "../interview/handlers.server";
import { createMailHandlers } from "../mail/handlers.server";
import { createPlacesHandlers } from "../places/handlers.server";
import { createResearchHandlers } from "../research/handlers.server";
import type { CompSeam, MarketSeam, RolesSeam } from "../seams";
import { createSourcesHandlers } from "../sources/handlers.server";
import { createRolesSeam } from "../sources/seam.server";
import { createMaintenanceHandlers } from "./maintenance.server";
import type { QueueName } from "./queues.server";
import type { Handlers } from "./types";

export function createHandlers(): Handlers<QueueName> {
	return {
		...createMailHandlers(),
		...createDraftsHandlers(),
		...createResearchHandlers(),
		...createDigestHandlers(),
		...createSourcesHandlers(),
		...createMaintenanceHandlers(),
		...createPlacesHandlers(),
		...createAutoProbeHandlers(),
		...createInterviewHandlers(),
		...createApiKeyHandlers(),
	};
}

export function createSeams(): {
	comp: CompSeam;
	market: MarketSeam;
	roles: RolesSeam;
} {
	return {
		comp: createCompSeam(),
		market: createMarketSeam(),
		roles: createRolesSeam(),
	};
}
