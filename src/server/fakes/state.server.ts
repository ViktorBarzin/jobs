/**
 * Shared plumbing for the fixture fakes (test only): the state directory
 * (FAKE_STATE_DIR) the web server, the worker and the test harness share,
 * JSON-lines call records, and the fixture files merged from every
 * `src/**\/__fixtures__/` directory.
 */
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

/** An input no fixture answers: the test that sent it must fail. */
export class FixtureMissingError extends Error {
	constructor(message: string) {
		super(message);
		this.name = "FixtureMissingError";
	}
}

/** `src/`, where fixtures live; the server, the worker and tests all run from the app root. */
export function fixturesRoot(): string {
	return resolve(process.cwd(), "src");
}

/** Every file under `src/` matching `pattern` (a Bun glob), sorted. */
export function fixtureFiles(pattern: string, root = fixturesRoot()): string[] {
	const glob = new Bun.Glob(pattern);
	return [...glob.scanSync({ cwd: root, onlyFiles: true })]
		.filter((path) => !path.includes("node_modules"))
		.sort()
		.map((path) => join(root, path));
}

export function ensureDir(path: string): string {
	mkdirSync(path, { recursive: true });
	return path;
}

export function readJson<T>(path: string, fallback: T): T {
	if (!existsSync(path)) return fallback;
	return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function writeJson(path: string, value: unknown): void {
	ensureDir(dirname(path));
	writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** One record per line; `null` state keeps records in memory only. */
export class CallLog<T> {
	readonly memory: T[] = [];
	constructor(private readonly path: string | null) {}

	append(record: T): void {
		this.memory.push(record);
		if (this.path === null) return;
		ensureDir(dirname(this.path));
		appendFileSync(this.path, `${JSON.stringify(record)}\n`);
	}

	/** Every record, from the file when there is one (all processes), else from memory. */
	all(): T[] {
		if (this.path === null) return [...this.memory];
		if (!existsSync(this.path)) return [];
		return readFileSync(this.path, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line) as T);
	}
}

/** Whitespace collapsed and trimmed: the form fixture keys are computed on. */
export function normaliseText(text: string): string {
	return text.replace(/\s+/g, " ").trim();
}

export function sha256Hex(text: string): string {
	return new Bun.CryptoHasher("sha256").update(text).digest("hex");
}
