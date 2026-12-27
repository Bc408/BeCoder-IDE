/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

export class ProgramRetirementError extends Error {
	constructor(error: unknown, cause: unknown = error) { super(String(error), { cause }); }
}

/** Protocol failure is recoverable only after the owned child has really closed. */
export async function retireProgram(stop: () => Promise<void>, close: () => Promise<void>,
	cleanup: (closed: boolean) => Promise<void>, report: (error: unknown) => void): Promise<void> {
	try { await stop(); } catch (error) { report(error); }
	let closed = false;
	try { await close(); closed = true; }
	catch (error) { throw new ProgramRetirementError(error); }
	finally {
		try { await cleanup(closed); } catch (error) { report(error); }
	}
}

/** One current program. Replaces the desired state, never queues old selections. */
export class CurrentProgram<K, T extends { stop(): Promise<void> }> {
	private desired: K | undefined;
	private active: { key: K; value: T } | undefined;
	private controller: AbortController | undefined;
	private transition: Promise<void> = Promise.resolve();
	private changing = false;
	private disposal: Promise<void> | undefined;
	private stopFailure: unknown;

	constructor(private readonly start: (key: K, signal: AbortSignal) => Promise<T>, private readonly output?: { dispose(): void }) {}

	get current(): { readonly key: K; readonly value: T } | undefined {
		return this.active?.key === this.desired && !this.controller?.signal.aborted ? this.active : undefined;
	}

	select(key: K | undefined): void {
		if (this.disposal || (this.desired === key && (this.changing || this.active))) { return; }
		this.desired = key;
		this.controller?.abort();
		if (this.changing || this.stopFailure) { return; }
		this.beginTransition();
	}

	private beginTransition(): void {
		this.changing = true;
		this.transition = this.reconcile().then(() => {
			this.changing = false;
			// A selection can arrive after reconcile returns but before this continuation.
			if (this.active?.key !== this.desired || (this.active && this.controller?.signal.aborted)) { this.beginTransition(); }
		}, error => { this.changing = false; throw error; });
		// Callers observe failures through ready(); avoid an unhandled background rejection.
		void this.transition.catch(() => undefined);
	}

	async ready(): Promise<void> {
		let transition: Promise<void>;
		do { transition = this.transition; await transition; } while (transition !== this.transition);
	}

	private async reconcile(): Promise<void> {
		while (this.active?.key !== this.desired || (this.active && this.controller?.signal.aborted)) {
			if (this.active) {
				const previous = this.active;
				// A failed retirement must never permit a second process.
				try { await previous.value.stop(); }
				catch (error) { this.stopFailure = error; throw error; }
				this.active = undefined;
			}
			const key = this.desired;
			if (key === undefined) { return; }
			const controller = this.controller = new AbortController();
			let value: T;
			try { value = await this.start(key, controller.signal); }
			catch (error) {
				if (error instanceof ProgramRetirementError) { this.stopFailure = error; throw error; }
				if (key !== this.desired) { continue; }
				throw error;
			}
			this.active = { key, value };
		}
	}

	dispose(): Promise<void> {
		if (!this.disposal) {
			this.select(undefined);
			// The language client can still append stderr until the last child closes.
			this.disposal = this.ready().finally(() => this.output?.dispose());
		}
		return this.disposal;
	}
}
