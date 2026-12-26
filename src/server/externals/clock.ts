import type { Clock } from "./types";

/** The wall clock. Tests use the fixture clock, which can be set. */
export const systemClock: Clock = { now: () => new Date() };
