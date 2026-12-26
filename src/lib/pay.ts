/**
 * Stated pay as a recruiter wrote it (`recruiter_threads.stated_pay`), and
 * money as the UI shows it: "£182k". Client-safe. Amounts are yearly, in the
 * stated currency; any part may be null.
 */
export interface PayRange {
	min: number | null;
	max: number | null;
}

export interface StatedPay {
	/** ISO 4217, e.g. GBP; null when the mail names no currency. */
	currency: string | null;
	base: PayRange | null;
	bonus: PayRange | null;
	equity: PayRange | null;
	total: PayRange | null;
	/** The exact phrase quoted from the mail. */
	text: string | null;
}

const SYMBOLS: Readonly<Record<string, string>> = {
	GBP: "£",
	USD: "$",
	EUR: "€",
};

/**
 * "£182k" for 182,000 GBP; "$1.2m" for 1,200,000 USD; "CHF 95k". Amounts
 * under 1,000 are shown whole ("£950").
 */
export function formatMoney(amount: number, currency = "GBP"): string {
	const code = currency.toUpperCase();
	const symbol = SYMBOLS[code];
	const prefix = symbol ?? `${code} `;
	const sign = amount < 0 ? "-" : "";
	const abs = Math.abs(amount);
	let body: string;
	if (abs >= 1_000_000) body = `${trim(abs / 1_000_000)}m`;
	else if (abs >= 1_000) body = `${Math.round(abs / 1_000)}k`;
	else body = String(Math.round(abs));
	return `${sign}${prefix}${body}`;
}

function trim(value: number): string {
	return (Math.round(value * 10) / 10).toString();
}

/** "£120k to £140k", "from £120k", "up to £140k", or null when neither end is known. */
export function formatRange(
	range: PayRange | null,
	currency = "GBP",
): string | null {
	if (!range) return null;
	const { min, max } = range;
	if (min !== null && max !== null)
		return min === max
			? formatMoney(min, currency)
			: `${formatMoney(min, currency)} to ${formatMoney(max, currency)}`;
	if (min !== null) return `from ${formatMoney(min, currency)}`;
	if (max !== null) return `up to ${formatMoney(max, currency)}`;
	return null;
}

/** True when any part of the pay names an amount. */
export function hasAmount(pay: StatedPay | null): boolean {
	if (!pay) return false;
	return [pay.base, pay.bonus, pay.equity, pay.total].some(
		(range) => range !== null && (range.min !== null || range.max !== null),
	);
}

/** One line for a thread row: the total if stated, else the base, else null. */
export function payHeadline(pay: StatedPay | null): string | null {
	if (!pay) return null;
	const currency = pay.currency ?? "GBP";
	const total = formatRange(pay.total, currency);
	if (total) return `${total} total`;
	const base = formatRange(pay.base, currency);
	if (base) return `${base} base`;
	return null;
}
