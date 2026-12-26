/**
 * The 38 companies job-hunter collected from job boards, with their board
 * (legacy `config/companies.yaml`, 2026-12-26). The legacy `companies`
 * table never stored the board, so the import sets `ats_type` and `ats_id`
 * from this list by legacy slug (research R8).
 */
import type { AtsType } from "../db/schema.server";

export interface BoardCompany {
	slug: string;
	atsType: AtsType;
	atsId: string;
}

const greenhouse = (slug: string, atsId = slug): BoardCompany => ({
	slug,
	atsType: "greenhouse",
	atsId,
});
const lever = (slug: string): BoardCompany => ({
	slug,
	atsType: "lever",
	atsId: slug,
});
const ashby = (slug: string): BoardCompany => ({
	slug,
	atsType: "ashby",
	atsId: slug,
});

export const BOARD_COMPANIES: readonly BoardCompany[] = [
	greenhouse("monzo"),
	greenhouse("stripe"),
	greenhouse("anthropic"),
	greenhouse("deepmind"),
	greenhouse("cloudflare"),
	greenhouse("datadog"),
	greenhouse("databricks"),
	greenhouse("figma"),
	greenhouse("pinterest"),
	greenhouse("airbnb"),
	greenhouse("robinhood"),
	greenhouse("apollo"),
	greenhouse("vercel"),
	greenhouse("klaviyo"),
	greenhouse("airtable"),
	greenhouse("xtx", "xtxmarketstechnologies"),
	greenhouse("janestreet"),
	greenhouse("drw", "drweng"),
	greenhouse("jumptrading"),
	greenhouse("maven-securities", "mavensecuritiesholdingltd"),
	greenhouse("optiver", "optiverus"),
	greenhouse("tower-research", "towerresearchcapital"),
	greenhouse("akuna", "akunacapital"),
	greenhouse("old-mission", "oldmissioncapital"),
	greenhouse("squarepoint", "squarepointcapital"),
	greenhouse("imc"),
	greenhouse("xai"),
	greenhouse("point72"),
	greenhouse("mangroup"),
	lever("palantir"),
	lever("spotify"),
	lever("metabase"),
	lever("mistral"),
	ashby("snowflake"),
	ashby("openai"),
	ashby("replit"),
	ashby("retool"),
	ashby("cohere"),
];
