/**
 * The fixture clock: the wall clock, unless a test set `clock.json` in the
 * state directory (`setFixtureClock`), which both the server and the worker
 * read on every call.
 */
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import type { Clock } from "../externals/types";
import { writeJson } from "./state.server";

function clockFile(stateDir: string): string {
	return join(stateDir, "clock.json");
}

export function createFixtureClock(stateDir: string | null): Clock {
	return {
		now() {
			if (stateDir === null) return new Date();
			const file = clockFile(stateDir);
			if (!existsSync(file)) return new Date();
			const { now } = JSON.parse(readFileSync(file, "utf8")) as { now: string };
			return new Date(now);
		},
	};
}

/** Fix the clock at `now`; null goes back to the wall clock. */
export function setFixtureClock(stateDir: string, now: Date | null): void {
	if (now === null) rmSync(clockFile(stateDir), { force: true });
	else writeJson(clockFile(stateDir), { now: now.toISOString() });
}
