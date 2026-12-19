/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../base/common/event.js';
import { Disposable, DisposableStore, toDisposable } from '../../../base/common/lifecycle.js';
import { generateUuid } from '../../../base/common/uuid.js';
import { IBrowserViewDialog, IBrowserViewDialogResponse } from '../common/browserView.js';

interface IQueuedDialog {
	readonly request: IBrowserViewDialog;
	readonly respond: (response: IBrowserViewDialogResponse) => void;
	readonly isValid: () => boolean;
}

/** Queues browser dialogs for the owning browser tab. */
export class BrowserViewDialogs extends Disposable {
	private readonly queue: IQueuedDialog[] = [];
	private readonly presentations = new Map<string, string>();
	private announced: IBrowserViewDialog | undefined;
	private generation = 0;
	private clearing = false;
	private disposed = false;

	private readonly _onDidChangeDialog = this._register(new Emitter<IBrowserViewDialog | undefined>());
	readonly onDidChangeDialog = this._onDidChangeDialog.event;
	private readonly _onDidCloseDialog = this._register(new Emitter<{ dialog: IBrowserViewDialog; response: IBrowserViewDialogResponse }>());
	readonly onDidCloseDialog = this._onDidCloseDialog.event;

	/** Each visible host subscribes for its lifetime. Its answers expire when it hides. */
	readonly onDidChangeDialogForPresentation: Event<IBrowserViewDialog | undefined> = (listener, thisArgs, disposables) => {
		const store = new DisposableStore();
		let presentationId: string | undefined;
		let delivered = false;
		const revoke = () => {
			if (presentationId) {
				this.presentations.delete(presentationId);
				presentationId = undefined;
			}
		};
		const publish = () => {
			delivered = true;
			revoke();
			const request = this.pendingDialog;
			if (request) {
				presentationId = generateUuid();
				this.presentations.set(presentationId, request.requestId);
			}
			listener.call(thisArgs, request && presentationId ? { ...request, requestId: presentationId } : undefined);
		};
		store.add(toDisposable(revoke));
		store.add(this.onDidChangeDialog(publish));
		// A synchronous IPC peer sends EventListen before its client listener is installed.
		// Subscribe first, then replay the live head only if no change already delivered it.
		queueMicrotask(() => {
			if (!store.isDisposed && !this.disposed && !delivered) {
				this.cancelInvalid();
				if (!store.isDisposed && !this.disposed && !delivered) {
					publish();
				}
			}
		});
		if (Array.isArray(disposables)) {
			disposables.push(store);
		} else {
			disposables?.add(store);
		}
		return store;
	};

	respondToPresentation(id: string, response: IBrowserViewDialogResponse): boolean {
		const requestId = this.presentations.get(id);
		return !!requestId && this.answer(requestId, response, () => this.presentations.get(id) === requestId);
	}

	get pendingDialog(): IBrowserViewDialog | undefined {
		return this.queue[0]?.request;
	}

	request(dialog: Omit<IBrowserViewDialog, 'requestId'>, respond: (response: IBrowserViewDialogResponse) => void, isValid: () => boolean = () => true): void {
		if (this.disposed || this.clearing || !isValid()) {
			respond({ accept: false });
			return;
		}
		this.queue.push({ request: { ...dialog, requestId: generateUuid() }, respond, isValid });
		this.publishPending();
	}

	private publishPending(): void {
		if (!this.clearing && this.announced !== this.pendingDialog) {
			this.announced = this.pendingDialog;
			this._onDidChangeDialog.fire(this.announced);
		}
	}

	cancelInvalid(): void {
		this.settleDialogs(entry => !entry.isValid());
	}

	respond(requestId: string, response: IBrowserViewDialogResponse): boolean {
		return this.answer(requestId, response, () => true);
	}

	private answer(requestId: string, response: IBrowserViewDialogResponse, isCurrent: () => boolean): boolean {
		this.cancelInvalid();
		const pending = this.queue[0];
		if (!pending || pending.request !== this.announced || pending.request.requestId !== requestId || !isCurrent()) {
			return false;
		}
		if (!response || typeof response.accept !== 'boolean' ||
			(response.promptText !== undefined && typeof response.promptText !== 'string')) {
			throw new Error('Invalid browser dialog response');
		}
		if (pending.request.type === 'login' && !pending.request.origin.startsWith('https:')) {
			// Insecure origins only show an explanation. Never forward user input.
			response = { accept: false };
		}
		if (pending.request.type === 'login' && response.accept && (typeof response.username !== 'string' || typeof response.password !== 'string')) {
			throw new Error('Invalid browser authentication response');
		}
		this.queue.shift();
		const generation = this.generation;
		this._onDidCloseDialog.fire({ dialog: pending.request, response: pending.request.type === 'login' ? { accept: response.accept } : response });
		try {
			// A close listener can synchronously navigate or detach the requesting frame.
			pending.respond(generation === this.generation && pending.isValid() && isCurrent() ? response : { accept: false });
		} finally {
			this.cancelInvalid();
		}
		return true;
	}

	settleAll(): void {
		this.generation++;
		this.settleDialogs(() => true);
	}

	settleJavaScriptDialogs(): void {
		this.settleDialogs(entry => entry.request.type !== 'login');
	}

	private settleDialogs(matches: (entry: IQueuedDialog) => boolean): void {
		const wasClearing = this.clearing;
		this.clearing = true;
		try {
			let pending = this.queue.filter(matches);
			while (pending.length) {
				for (const entry of pending) {
					this.queue.splice(this.queue.indexOf(entry), 1);
				}
				if (pending[0].request === this.announced) {
					this._onDidCloseDialog.fire({ dialog: pending[0].request, response: { accept: false } });
				}
				for (const dialog of pending) {
					dialog.respond({ accept: false });
				}
				// Cancellation can synchronously detach more frames. Never show them in between.
				pending = this.queue.filter(entry => !entry.isValid());
			}
		} finally {
			this.clearing = wasClearing;
			this.publishPending();
		}
	}

	override dispose(): void {
		this.disposed = true;
		this.settleAll();
		super.dispose();
	}
}
