import { expect, test } from "bun:test";

import { parseMarkdown } from "./markdown";

test("a research report parses into headings, lists and paragraphs, never HTML", () => {
	const blocks = parseMarkdown(
		"## Pay bands\n\nAround **£95k** base.\nRough guide.\n\n## Red flags\n\n- Layoffs\n- On-call <script>x</script>\n\n_No web search was made._",
	);
	expect(blocks).toMatchObject([
		{ kind: "heading", text: "Pay bands" },
		{
			kind: "paragraph",
			inlines: [
				{ kind: "text", text: "Around " },
				{ kind: "bold", text: "£95k" },
				{ kind: "text", text: " base. Rough guide." },
			],
		},
		{ kind: "heading", text: "Red flags" },
		{
			kind: "list",
			items: [
				{ inlines: [{ kind: "text", text: "Layoffs" }] },
				{ inlines: [{ kind: "text", text: "On-call <script>x</script>" }] },
			],
		},
		{
			kind: "paragraph",
			inlines: [{ kind: "italic", text: "No web search was made." }],
		},
	]);
	expect(blocks.map((b) => b.key)).toEqual(["b0", "b1", "b2", "b3", "b4"]);
	expect(blocks).toHaveLength(5);
});
