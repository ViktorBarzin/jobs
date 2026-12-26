/** The fixture noreply mailer (test only): records each Digest under `<state>/noreply/`. */
import { join } from "node:path";

import type { NoreplyMail, NoreplyMailer } from "../externals/types";
import { CallLog } from "./state.server";

export interface NoreplyRecord extends NoreplyMail {
	at: string;
	from: string;
}

function file(stateDir: string | null): string | null {
	return stateDir === null ? null : join(stateDir, "noreply", "sent.jsonl");
}

export function readNoreplyOutbox(stateDir: string): NoreplyRecord[] {
	return new CallLog<NoreplyRecord>(file(stateDir)).all();
}

export function createFixtureNoreply(
	stateDir: string | null,
): NoreplyMailer & { sent(): NoreplyRecord[] } {
	const log = new CallLog<NoreplyRecord>(file(stateDir));
	return {
		async send(mail) {
			log.append({
				...mail,
				at: new Date().toISOString(),
				from: "Jobs <noreply@viktorbarzin.me>",
			});
		},
		sent: () => log.all(),
	};
}
