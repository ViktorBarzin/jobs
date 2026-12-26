import { describe, expect, test } from "bun:test";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";

import { AdminOps, type AdminOpsActions } from "./admin-ops";

function renderOps(actions: AdminOpsActions) {
	const client = new QueryClient({
		defaultOptions: { mutations: { retry: false } },
	});
	return render(
		<QueryClientProvider client={client}>
			<AdminOps {...actions} />
		</QueryClientProvider>,
	);
}

describe("Admin Operations screen", () => {
	test("mailbox.encrypted-credentials: Re-encrypt now shows what was rewritten and what is left", async () => {
		let calls = 0;
		renderOps({
			rekey: async () => {
				calls += 1;
				return { rewritten: 3, remainingOnOldKey: 1 };
			},
			sync: async () => ({ created: 0, existing: 0, updated: 0 }),
		});
		fireEvent.click(screen.getByRole("button", { name: "Re-encrypt now" }));
		expect(await screen.findByTestId("op-rekey-result")).toHaveTextContent(
			"Rewrote 3 credentials. 1 credential is still on the old key.",
		);
		expect(calls).toBe(1);
	});

	test("jobs.sources: Sync watches shows created and existing counts", async () => {
		renderOps({
			rekey: async () => ({ rewritten: 0, remainingOnOldKey: 0 }),
			sync: async () => ({ created: 7, existing: 3, updated: 0 }),
		});
		fireEvent.click(screen.getByRole("button", { name: "Sync watches" }));
		expect(await screen.findByTestId("op-cdio-result")).toHaveTextContent(
			"Created 7 watches. 3 were already there.",
		);
	});

	test("jobs.sources: Sync watches reports the watches moved from an old notification URL", async () => {
		renderOps({
			rekey: async () => ({ rewritten: 0, remainingOnOldKey: 0 }),
			sync: async () => ({
				created: 0,
				existing: 1,
				updated: 2,
			}),
		});
		fireEvent.click(screen.getByRole("button", { name: "Sync watches" }));
		expect(await screen.findByTestId("op-cdio-result")).toHaveTextContent(
			"Created 0 watches. 1 was already there. 2 were moved from an old URL to Jobs.",
		);
	});

	test("access.single-admin: a refused call shows the server's message", async () => {
		renderOps({
			rekey: async () => ({ rewritten: 0, remainingOnOldKey: 0 }),
			sync: async () => {
				throw new Error("admins only");
			},
		});
		fireEvent.click(screen.getByRole("button", { name: "Sync watches" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("admins only");
	});
});
