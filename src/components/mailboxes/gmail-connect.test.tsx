import { describe, expect, test } from "bun:test";
import { render, screen } from "@testing-library/react";

import { GmailConnect } from "./gmail-connect";

describe("Gmail connect card", () => {
	test("mailbox.gmail-cap: at 100 Users it says Gmail connect is full", () => {
		render(<GmailConnect state="full" />);
		expect(screen.getByTestId("gmail-closed").textContent).toContain(
			"full at 100 Users",
		);
	});

	test("mailbox.google-oauth: switched off, it says Gmail connect is not available, not full", () => {
		render(<GmailConnect state="off" />);
		const text = screen.getByTestId("gmail-closed").textContent ?? "";
		expect(text).toContain("not available yet");
		expect(text).not.toContain("full");
	});

	test("mailbox.google-oauth: open, it offers Connect Gmail", () => {
		render(<GmailConnect state="open" />);
		expect(screen.getByTestId("gmail-connect-button")).toBeTruthy();
	});
});
