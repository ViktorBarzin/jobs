/** A survey PDF as tables, one per page that has a header row (uk-surveys.ts). */
import { extractTextItems } from "unpdf";

import { type Table, tableFromItems } from "./uk-surveys";

export async function surveyTablesFromPdf(bytes: Uint8Array): Promise<Table[]> {
	const { items } = await extractTextItems(new Uint8Array(bytes));
	const tables: Table[] = [];
	for (const page of items) {
		const table = tableFromItems(page);
		if (table) tables.push(table);
	}
	return tables;
}
