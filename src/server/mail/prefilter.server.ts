/**
 * The prefilter (research R12), ported from recruiter-responder's
 * `prefilter.py`: obvious non-recruiter mail is decided without an LLM
 * call. Rules in order of signal strength, first match wins. A skipped
 * message keeps only its message key (`mailbox.recruiter-only-storage`).
 *
 * Two changes from the port: the "own domain" is the Connected Mailbox's
 * domain unless it is a public mail provider's (a Gmail User's recruiters
 * write from gmail.com too), and mail from the mailbox's own address is
 * always the User's, never a recruiter's.
 */
import type { RawMessage } from "../externals/types";

export type SkipReason =
	| "own_address"
	| "self_domain"
	| "list_unsubscribe"
	| "auto_submitted"
	| "noreply_pattern"
	| "denylist_domain";

/**
 * `noreply`, `no-reply`, `donotreply`, `do-not-reply`, `mailer-daemon`,
 * `postmaster`, `bounce(s|-anything)`, `notification(s)`; anchored so a
 * name that merely contains "reply" passes.
 */
const NOREPLY_LOCALPART =
	/^(no[-_]?reply|do[-_]?not[-_]?reply|mailer-daemon|postmaster|bounce(s|-.*)?|notifications?)$/i;

/** Domains many people share: never treated as the User's own domain. */
const PUBLIC_PROVIDERS = [
	"gmail.com",
	"googlemail.com",
	"outlook.com",
	"hotmail.com",
	"hotmail.co.uk",
	"live.com",
	"live.co.uk",
	"msn.com",
	"yahoo.com",
	"yahoo.co.uk",
	"ymail.com",
	"icloud.com",
	"me.com",
	"mac.com",
	"aol.com",
	"proton.me",
	"protonmail.com",
	"pm.me",
	"gmx.com",
	"gmx.co.uk",
	"mail.com",
	"zoho.com",
	"fastmail.com",
	"hey.com",
	"tutanota.com",
	"yandex.com",
];

/**
 * Senders of newsletters and notifications that send no List-Unsubscribe
 * header. LinkedIn is not here: a recruiter's InMail is mirrored from it.
 */
export const DEFAULT_DENYLIST = [
	"substack.com",
	"alphasignal.ai",
	"news.google.com",
	"medium.com",
	"glassdoor.com",
	"indeed.com",
	"indeedemail.com",
	"totaljobs.com",
	"reed.co.uk",
	"cv-library.co.uk",
];

function domainOf(address: string): string {
	const at = address.lastIndexOf("@");
	if (at < 0 || at === address.length - 1) return "";
	return address
		.slice(at + 1)
		.trim()
		.toLowerCase();
}

function localPartOf(address: string): string {
	const at = address.lastIndexOf("@");
	if (at <= 0) return "";
	return address.slice(0, at).trim().toLowerCase();
}

/** True when `domain` is one of `candidates` or a subdomain of one. */
export function domainMatches(
	domain: string,
	candidates: readonly string[],
): boolean {
	if (!domain) return false;
	return candidates.some((candidate) => {
		const c = candidate.toLowerCase().replace(/^\.+/, "");
		return domain === c || domain.endsWith(`.${c}`);
	});
}

/** The domains a mailbox's own mail comes from: its own, unless a public provider's. */
export function selfDomainsFor(mailboxAddress: string): string[] {
	const domain = domainOf(mailboxAddress);
	if (!domain || domainMatches(domain, PUBLIC_PROVIDERS)) return [];
	return [domain];
}

export interface PrefilterOptions {
	/** The Connected Mailbox's address. */
	ownAddress: string;
	selfDomains: readonly string[];
	denylist: readonly string[];
}

type PrefilterInput = Pick<RawMessage, "from" | "headers">;

/** The reason to skip the message without an LLM call, or null to classify it. */
export function prefilter(
	message: PrefilterInput,
	options: PrefilterOptions,
): SkipReason | null {
	const from = message.from.address.trim().toLowerCase();
	const domain = domainOf(from);
	const local = localPartOf(from);

	if (from && from === options.ownAddress.trim().toLowerCase())
		return "own_address";
	// Recruiters never write from the User's own domain: probes, alerts, colleagues.
	if (domain && domainMatches(domain, options.selfDomains))
		return "self_domain";
	// RFC 2369 / 8058: newsletters and marketing; recruiters do not set it.
	if (message.headers.listUnsubscribe?.trim()) return "list_unsubscribe";
	// RFC 3834: autoresponders, bounces, vacation replies. `no` means a person sent it.
	const auto = message.headers.autoSubmitted?.trim().toLowerCase();
	if (auto && auto !== "no") return "auto_submitted";
	if (local && NOREPLY_LOCALPART.test(local)) return "noreply_pattern";
	if (domain && domainMatches(domain, options.denylist))
		return "denylist_domain";
	return null;
}
