/**
 * `externals(db)`: every client to the world outside Jobs, for the web
 * server and the worker alike. With FAKE_EXTERNALS=fixtures (NODE_ENV=test
 * only, env.server.ts) these are the fixture fakes over FAKE_STATE_DIR, so
 * the server, the worker and the test harness share one fake world and no
 * request leaves the machine. Otherwise they are the real clients, built by
 * the unit that owns each.
 */
import type { Db } from "../db.server";
import { createNoreplyMailer } from "../digest/noreply.server";
import {
	fakeExternals,
	fakeStateDir,
	googleOAuth,
	smtpSettings,
} from "../env.server";
import { createFixtureClock } from "../fakes/clock.server";
import { createFixtureGoogle } from "../fakes/fixture-google.server";
import { createFixtureHttp } from "../fakes/fixture-http.server";
import { createFixtureImap } from "../fakes/fixture-imap.server";
import { createFixtureLlm } from "../fakes/fixture-llm.server";
import { createFixtureNoreply } from "../fakes/fixture-noreply.server";
import { createFixtureSmtp } from "../fakes/fixture-smtp.server";
import { createLlmProvider } from "../llm/provider.server";
import {
	createGoogleApi,
	createImapReader,
	createSmtpSender,
} from "../mail/transports.server";
import { systemClock } from "./clock";
import { createHttp } from "./http.server";
import type {
	Clock,
	GoogleApi,
	HttpGet,
	ImapLogin,
	LlmProvider,
	MailLogin,
	MailReader,
	MailSender,
	NoreplyMailer,
} from "./types";

export interface Externals {
	llm: LlmProvider;
	google: GoogleApi;
	/** An IMAP mailbox, after the host guard. */
	imap(login: ImapLogin): MailReader;
	/** An SMTP submission login, after the host guard. */
	smtp(login: MailLogin): MailSender;
	http: HttpGet;
	noreply: NoreplyMailer;
	clock: Clock;
	/** True when these are the fixture fakes. */
	fake: boolean;
}

const cache = new WeakMap<Db, Externals>();

function build(db: Db): Externals {
	if (fakeExternals()) {
		const stateDir = fakeStateDir();
		return {
			llm: createFixtureLlm({ db, stateDir }),
			google: createFixtureGoogle(stateDir),
			imap: createFixtureImap(stateDir),
			smtp: createFixtureSmtp(stateDir),
			http: createFixtureHttp({ stateDir }),
			noreply: createFixtureNoreply(stateDir),
			clock: createFixtureClock(stateDir),
			fake: true,
		};
	}
	return {
		llm: createLlmProvider({ db, clock: systemClock }),
		google: createGoogleApi(googleOAuth()),
		imap: createImapReader,
		smtp: createSmtpSender,
		http: createHttp(),
		noreply: createNoreplyMailer(smtpSettings()),
		clock: systemClock,
		fake: false,
	};
}

/** The clients for this database, built once per process. */
export function externals(db: Db): Externals {
	let built = cache.get(db);
	if (!built) {
		built = build(db);
		cache.set(db, built);
	}
	return built;
}
