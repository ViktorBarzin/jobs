import { describe, expect, test } from "bun:test";
import { render, screen } from "@testing-library/react";

import { MessageBody } from "./message-body";

describe("Recruiter Thread message", () => {
	test("inbox.message-markdown: bare URLs and Markdown links are links that open in a new tab", () => {
		const { container } = render(
			<MessageBody
				text={
					"See https://jobs.example.com/role/42 or [the team page](https://example.com/team)."
				}
			/>,
		);
		const bare = screen.getByRole("link", {
			name: "https://jobs.example.com/role/42",
		});
		expect(bare.getAttribute("href")).toBe("https://jobs.example.com/role/42");
		const named = screen.getByRole("link", { name: "the team page" });
		expect(named.getAttribute("href")).toBe("https://example.com/team");
		for (const a of container.querySelectorAll("a")) {
			expect(a.getAttribute("target")).toBe("_blank");
			expect(a.getAttribute("rel")).toBe("noopener noreferrer nofollow");
		}
	});

	test("inbox.message-markdown: lists and emphasis are formatted and single line breaks are kept", () => {
		const { container } = render(
			<MessageBody
				text={"Hi Viktor,\nThe role is **remote**.\n\n- Go\n- Kafka"}
			/>,
		);
		expect(container.querySelector("strong")?.textContent).toBe("remote");
		expect(container.querySelectorAll("li")).toHaveLength(2);
		expect(container.querySelector("br")).not.toBeNull();
	});

	test("inbox.message-markdown: raw HTML shows as text, javascript: links and remote images are not live", () => {
		const { container } = render(
			<MessageBody
				text={
					"<script>alert(1)</script>\n\n[click](javascript:alert(1))\n\n![pixel](https://tracker.example.com/p.gif)"
				}
			/>,
		);
		expect(container.querySelector("script")).toBeNull();
		expect(container.textContent).toContain("<script>alert(1)</script>");
		expect(container.querySelector("img")).toBeNull();
		const image = screen.getByRole("link", { name: "Image: pixel" });
		expect(image.getAttribute("href")).toBe(
			"https://tracker.example.com/p.gif",
		);
		for (const a of container.querySelectorAll("a"))
			expect(a.getAttribute("href") ?? "").not.toContain("javascript:");
	});
});
