/**
 * The Auto Probe send window (spec 002 `autoprobe.send-window`,
 * contracts/auto-probe.md): one hour after sorting, Monday to Friday 08:00
 * to 19:00 in the User's time zone, else 08:00 of the next weekday. Pure,
 * `Intl.DateTimeFormat` only: the worker and the Inbox both import it.
 */

/** The window opens at 08:00 and closes at 19:00 local time. */
export const WINDOW_OPEN_HOUR = 8;
export const WINDOW_CLOSE_HOUR = 19;
/** An Auto Probe leaves at least this long after its thread was sorted. */
export const AUTO_PROBE_DELAY_MS = 60 * 60 * 1000;

const WEEKDAYS: Record<string, number> = {
	Mon: 1,
	Tue: 2,
	Wed: 3,
	Thu: 4,
	Fri: 5,
	Sat: 6,
	Sun: 7,
};

interface LocalParts {
	year: number;
	month: number;
	day: number;
	hour: number;
	minute: number;
	second: number;
	/** ISO weekday: 1 Monday to 7 Sunday. */
	weekday: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(tz: string): Intl.DateTimeFormat {
	let f = formatters.get(tz);
	if (!f) {
		f = new Intl.DateTimeFormat("en-US", {
			timeZone: tz,
			hourCycle: "h23",
			year: "numeric",
			month: "2-digit",
			day: "2-digit",
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
			weekday: "short",
		});
		formatters.set(tz, f);
	}
	return f;
}

function localParts(t: Date, tz: string): LocalParts {
	const parts: Record<string, string> = {};
	for (const part of formatter(tz).formatToParts(t))
		parts[part.type] = part.value;
	const num = (key: string) => Number(parts[key]);
	return {
		year: num("year"),
		month: num("month"),
		day: num("day"),
		hour: num("hour"),
		minute: num("minute"),
		second: num("second"),
		weekday: WEEKDAYS[parts.weekday ?? ""] ?? 0,
	};
}

/** Milliseconds the zone is ahead of UTC at instant `ms`. */
function offsetAt(ms: number, tz: string): number {
	const p = localParts(new Date(ms), tz);
	const asUtc = Date.UTC(
		p.year,
		p.month - 1,
		p.day,
		p.hour,
		p.minute,
		p.second,
	);
	return asUtc - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant of a local wall time in `tz`. Two passes settle the offset
 * across a clock change; a time inside a spring-forward gap lands after it.
 */
function zonedInstant(
	year: number,
	month: number,
	day: number,
	hour: number,
	minute: number,
	tz: string,
): Date {
	const wall = Date.UTC(year, month - 1, day, hour, minute);
	const first = wall - offsetAt(wall, tz);
	const second = wall - offsetAt(first, tz);
	return new Date(second);
}

function isWeekday(weekday: number): boolean {
	return weekday >= 1 && weekday <= 5;
}

/** A YYYY-MM-DD calendar day moved by `days`. */
function addDays(
	day: { year: number; month: number; day: number },
	days: number,
): { year: number; month: number; day: number } {
	const d = new Date(Date.UTC(day.year, day.month - 1, day.day + days));
	return {
		year: d.getUTCFullYear(),
		month: d.getUTCMonth() + 1,
		day: d.getUTCDate(),
	};
}

/** ISO weekday (1 Monday to 7 Sunday) of a calendar day. */
function weekdayOf(day: { year: number; month: number; day: number }): number {
	const js = new Date(Date.UTC(day.year, day.month - 1, day.day)).getUTCDay();
	return js === 0 ? 7 : js;
}

/**
 * When an Auto Probe sorted at `t` sends: `t + 1h` when that is Monday to
 * Friday from 08:00 to before 19:00 in `tz`; otherwise 08:00 local of the
 * next weekday, or of the same day when it is a weekday before 08:00.
 */
export function autoProbeSendAt(t: Date, tz: string): Date {
	const candidate = new Date(t.getTime() + AUTO_PROBE_DELAY_MS);
	const p = localParts(candidate, tz);
	if (
		isWeekday(p.weekday) &&
		p.hour >= WINDOW_OPEN_HOUR &&
		p.hour < WINDOW_CLOSE_HOUR
	)
		return candidate;
	let day = { year: p.year, month: p.month, day: p.day };
	if (!(isWeekday(p.weekday) && p.hour < WINDOW_OPEN_HOUR))
		day = addDays(day, 1);
	while (!isWeekday(weekdayOf(day))) day = addDays(day, 1);
	return zonedInstant(day.year, day.month, day.day, WINDOW_OPEN_HOUR, 0, tz);
}

const pad = (n: number, width = 2) => String(n).padStart(width, "0");

/** The local calendar day of `t` in `tz`, as YYYY-MM-DD. */
export function localDay(t: Date, tz: string): string {
	const p = localParts(t, tz);
	return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}`;
}

/** The instants a local day spans: `start` inclusive, `end` exclusive (23, 24 or 25 hours). */
export function localDayBounds(
	day: string,
	tz: string,
): { start: Date; end: Date } {
	const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
	if (!match) throw new Error(`not a YYYY-MM-DD day: ${day}`);
	const today = {
		year: Number(match[1]),
		month: Number(match[2]),
		day: Number(match[3]),
	};
	const next = addDays(today, 1);
	return {
		start: zonedInstant(today.year, today.month, today.day, 0, 0, tz),
		end: zonedInstant(next.year, next.month, next.day, 0, 0, tz),
	};
}

/** `HH:MM`, 24-hour, in `tz`: what "Sends at" shows. */
export function formatLocalTime(t: Date, tz: string): string {
	const p = localParts(t, tz);
	return `${pad(p.hour)}:${pad(p.minute)}`;
}

const IANA_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(\/[A-Za-z0-9_+-]+)*$/;

/** An IANA zone name the runtime knows, e.g. `Europe/London` or `UTC`; offsets like `+01:00` are refused. */
export function isIanaTimeZone(s: string): boolean {
	if (s.length === 0 || s.length > 64 || !IANA_NAME.test(s)) return false;
	try {
		new Intl.DateTimeFormat("en-US", { timeZone: s });
		return true;
	} catch {
		return false;
	}
}
