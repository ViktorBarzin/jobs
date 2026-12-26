/**
 * The few Markdown shapes a Company Research report uses, parsed into
 * blocks the panel renders as React elements (never as HTML, so a report
 * cannot inject markup): headings, bullet lists, paragraphs, and inline
 * **bold** and _italic_. Every part carries a key from its position.
 */
export interface Inline {
	key: string;
	kind: "text" | "bold" | "italic";
	text: string;
}

export interface ListItem {
	key: string;
	inlines: Inline[];
}

export type Block =
	| { key: string; kind: "heading"; text: string }
	| { key: string; kind: "list"; items: ListItem[] }
	| { key: string; kind: "paragraph"; inlines: Inline[] };

const INLINE = /(\*\*[^*]+\*\*|_[^_]+_|\*[^*\s][^*]*\*)/g;

export function parseInline(text: string, prefix = "i"): Inline[] {
	const out: Inline[] = [];
	for (const part of text.split(INLINE)) {
		if (!part) continue;
		const key = `${prefix}.${out.length}`;
		if (part.startsWith("**") && part.endsWith("**") && part.length > 4)
			out.push({ key, kind: "bold", text: part.slice(2, -2) });
		else if (
			part.length > 2 &&
			((part.startsWith("_") && part.endsWith("_")) ||
				(part.startsWith("*") && part.endsWith("*")))
		)
			out.push({ key, kind: "italic", text: part.slice(1, -1) });
		else out.push({ key, kind: "text", text: part });
	}
	return out;
}

export function parseMarkdown(markdown: string): Block[] {
	const blocks: Block[] = [];
	let paragraph: string[] = [];
	let list: string[] | null = null;
	const nextKey = () => `b${blocks.length}`;
	const endParagraph = () => {
		if (paragraph.length === 0) return;
		const key = nextKey();
		blocks.push({
			key,
			kind: "paragraph",
			inlines: parseInline(paragraph.join(" "), key),
		});
		paragraph = [];
	};
	const endList = () => {
		if (!list) return;
		const key = nextKey();
		blocks.push({
			key,
			kind: "list",
			items: list.map((text, i) => ({
				key: `${key}.${i}`,
				inlines: parseInline(text, `${key}.${i}`),
			})),
		});
		list = null;
	};
	for (const raw of markdown.split("\n")) {
		const line = raw.trim();
		const heading = /^#{1,6}\s+(.*)$/.exec(line);
		const item = /^(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
		if (!line) {
			endParagraph();
			endList();
		} else if (heading) {
			endParagraph();
			endList();
			blocks.push({ key: nextKey(), kind: "heading", text: heading[1] ?? "" });
		} else if (item) {
			endParagraph();
			list ??= [];
			list.push(item[1] ?? "");
		} else if (list && list.length > 0) {
			list[list.length - 1] = `${list[list.length - 1]} ${line}`;
		} else paragraph.push(line);
	}
	endParagraph();
	endList();
	return blocks;
}
