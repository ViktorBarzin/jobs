/**
 * A counting semaphore inside one process. The house back end holds one of
 * 1, so Jobs never has two calls in claude-agent-service's shared queue
 * (research R4) and a History Scan cannot fill it.
 */
export class Semaphore {
	private active = 0;
	private readonly waiting: (() => void)[] = [];

	constructor(private readonly limit: number) {
		if (limit < 1) throw new Error("a semaphore needs a limit of 1 or more");
	}

	/** Calls running now. */
	get running(): number {
		return this.active;
	}

	/** Calls waiting for a slot. */
	get queued(): number {
		return this.waiting.length;
	}

	async run<T>(task: () => Promise<T>): Promise<T> {
		if (this.active >= this.limit)
			await new Promise<void>((resolve) => this.waiting.push(resolve));
		else this.active += 1;
		try {
			return await task();
		} finally {
			const next = this.waiting.shift();
			// The slot passes straight to the next caller, so `active` stays put.
			if (next) next();
			else this.active -= 1;
		}
	}
}
