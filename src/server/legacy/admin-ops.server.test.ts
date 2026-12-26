import { describe, expect, test } from "bun:test";
import { ApiError } from "@viktorbarzin/runtime";

import { type AdminCheck, asAdmin } from "./admin-ops.server";

interface User {
	admin: boolean;
}

const check: AdminCheck<User> = {
	requireMember: async (request) => ({
		admin: request.headers.get("x-test-admin") === "yes",
	}),
	requireAdmin: async (user) => {
		if (!user.admin) throw new ApiError(403, "forbidden", "admins only");
	},
};

function request(admin: boolean): Request {
	return new Request("http://jobs.test/_serverFn/x", {
		headers: { "x-test-admin": admin ? "yes" : "no" },
	});
}

describe("Admin Operations guard", () => {
	test("access.single-admin: a non-admin gets 403 and the operation never runs", async () => {
		let ran = false;
		const error = await asAdmin(check, request(false), async () => {
			ran = true;
		}).catch((e: unknown) => e);
		expect(error).toBeInstanceOf(ApiError);
		expect((error as ApiError).status).toBe(403);
		expect(ran).toBe(false);
	});

	test("access.single-admin: the Admin's call runs the operation", async () => {
		expect(await asAdmin(check, request(true), async () => "done")).toBe(
			"done",
		);
	});
});
