/**
 * The compare track's scale: every value shown on it fits, with a little
 * room at each end. Pure, so the positions are testable without a browser.
 */
export interface TrackScale {
	lo: number;
	hi: number;
	/** 0 to 100: where `value` sits on the track. */
	pct(value: number): number;
}

/** Room at each end, as a share of the span. */
const PAD = 0.08;

export function trackScale(values: readonly number[]): TrackScale {
	const finite = values.filter((v) => Number.isFinite(v));
	const min = finite.length ? Math.min(...finite) : 0;
	const max = finite.length ? Math.max(...finite) : 0;
	const span = max - min || Math.max(max, 1) * 0.2;
	const lo = Math.max(0, min - span * PAD);
	const hi = max + span * PAD;
	return {
		lo,
		hi,
		pct: (value) =>
			Math.min(100, Math.max(0, ((value - lo) / (hi - lo)) * 100)),
	};
}

/** "260" in a £k box is 260,000; empty, zero or junk is null. */
export function parseThousands(text: string): number | null {
	const trimmed = text.trim();
	if (!trimmed) return null;
	const value = Number(trimmed);
	return Number.isFinite(value) && value > 0 ? Math.round(value * 1000) : null;
}
