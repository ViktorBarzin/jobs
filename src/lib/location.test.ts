/** The golden cases of job-hunter's tests/test_location.py, unchanged. */
import { describe, expect, test } from "bun:test";

import { locationBucket, locationName } from "./location";

describe("locationBucket", () => {
	test("unspecified for none", () => {
		expect(locationBucket(null)).toBe("unspecified");
		expect(locationBucket("")).toBe("unspecified");
	});

	test.each([
		"London, UK",
		"London",
		"Greater London",
		"London Area, United Kingdom",
		"City of London",
		"LONDON",
	])("%p is london", (value) => {
		expect(locationBucket(value)).toBe("london");
	});

	test("remote with a region", () => {
		expect(locationBucket("Remote, UK")).toBe("remote_uk");
		expect(locationBucket("Remote - United States")).toBe("remote_us");
		expect(locationBucket("Remote, EMEA")).toBe("remote_emea");
		expect(locationBucket("Remote - Europe")).toBe("remote_eu");
		expect(locationBucket("Worldwide (Remote)")).toBe("remote_global");
		expect(locationBucket("REMOTE (US)")).toBe("remote_us");
		expect(locationBucket("REMOTE (US only)")).toBe("remote_us");
		expect(locationBucket("REMOTE (US/Canada)")).toBe("remote_us");
		expect(locationBucket("REMOTE (India)")).toBe("remote_apac");
		// "us" only as a whole word.
		expect(locationBucket("Remote, Russia")).toBe("remote_global");
		expect(locationBucket("Remote (Belarus)")).toBe("remote_global");
	});

	test("remote from the policy", () => {
		expect(locationBucket("Anywhere", "remote")).toBe("remote_global");
	});

	test("a plain city", () => {
		expect(locationBucket("Berlin, Germany")).toBe("berlin");
		expect(locationBucket("New York, NY, USA")).toBe("new-york");
		expect(locationBucket("Dublin")).toBe("dublin");
	});

	test("several locations take the first", () => {
		expect(locationBucket("London / Dublin / Remote")).toBe("london");
		expect(locationBucket("Dublin / Berlin")).toBe("dublin");
	});

	test("bucket names for the UI", () => {
		expect(locationName("london")).toBe("London");
		expect(locationName("remote_uk")).toBe("Remote, UK");
		expect(locationName("new-york")).toBe("New York");
		expect(locationName("unspecified")).toBe("Not stated");
	});
});
