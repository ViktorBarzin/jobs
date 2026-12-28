/**
 * Probe Topics (`profile.probe-topics`): the catalogue, the input rules that
 * hold everywhere, and the read of the stored column.
 */
import { describe, expect, test } from "bun:test";

import {
	DEFAULT_PROBE_TOPICS,
	PROBE_TOPICS,
	parseStoredProbeTopics,
	probeTopicBullets,
	probeTopicsInput,
} from "./probe-topics";

describe("profile.probe-topics", () => {
	test("profile.probe-topics: a fixed list of 12, pay band first; a new User starts with pay band, level and location", () => {
		expect(PROBE_TOPICS.map((t) => t.label)).toEqual([
			"the pay band for the level: base, bonus and equity",
			"the level",
			"location and the office or remote policy",
			"who the role reports to",
			"the team and what it owns",
			"the AI tooling budget and which tools are allowed",
			"the interview steps and timeline",
			"visa sponsorship and relocation support",
			"on-call expectations",
			"the learning and conference budget",
			"pension, holiday and parental leave",
			"any sign-on bonus",
		]);
		expect(DEFAULT_PROBE_TOPICS).toEqual({
			ticked: ["pay_band", "level", "location"],
			own: [],
		});
	});

	test("profile.probe-topics: the pay band cannot be unticked; ticks come back in catalogue order without repeats", () => {
		expect(
			probeTopicsInput.parse({
				ticked: ["sign_on_bonus", "team", "team"],
				own: [],
			}),
		).toEqual({ ticked: ["pay_band", "team", "sign_on_bonus"], own: [] });
	});

	test("profile.probe-topics: up to 5 own lines of at most 200 characters; blank lines are dropped", () => {
		expect(
			probeTopicsInput.parse({
				ticked: [],
				own: ["  the stack  ", "", "   "],
			}).own,
		).toEqual(["the stack"]);
		expect(
			probeTopicsInput.safeParse({ ticked: [], own: ["x".repeat(200)] })
				.success,
		).toBe(true);
		expect(
			probeTopicsInput.safeParse({ ticked: [], own: ["x".repeat(201)] })
				.success,
		).toBe(false);
		expect(
			probeTopicsInput.safeParse({
				ticked: [],
				own: ["a", "b", "c", "d", "e"],
			}).success,
		).toBe(true);
		expect(
			probeTopicsInput.safeParse({
				ticked: [],
				own: ["a", "b", "c", "d", "e", "f"],
			}).success,
		).toBe(false);
		expect(
			probeTopicsInput.safeParse({ ticked: ["salary"], own: [] }).success,
		).toBe(false);
	});

	test("profile.probe-topics: a stored value with an id no longer in the list still reads, with the pay band", () => {
		expect(
			parseStoredProbeTopics({ ticked: ["retired_topic", "visa"], own: ["x"] }),
		).toEqual({ ticked: ["pay_band", "visa"], own: ["x"] });
		expect(parseStoredProbeTopics(null)).toEqual(DEFAULT_PROBE_TOPICS);
	});

	test("draft.topics-placeholder: one bullet per topic", () => {
		expect(
			probeTopicBullets({ ticked: ["pay_band"], own: ["the stack"] }),
		).toBe("- the pay band for the level: base, bonus and equity\n- the stack");
	});
});
