/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { IBrowserViewDialog, IBrowserViewDialogResponse } from '../../../../platform/browserView/common/browserView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IBrowserViewModel } from '../common/browserView.js';

/** Presents the visible native view host's pending dialog. */
export class BrowserDialogs extends Disposable {
	private readonly active = this._register(new MutableDisposable<DisposableStore>());
	private readonly modelStore = this._register(new DisposableStore());
	private model: IBrowserViewModel | undefined;
	private visible = false;
	private requestId: string | undefined;

	constructor(
		@IDialogService private readonly dialogService: IDialogService,
		@ILogService private readonly logService: ILogService,
	) {
		super();
	}

	setModel(model: IBrowserViewModel | undefined): void {
		this.model = model;
		this.updateSubscription();
	}

	setVisible(visible: boolean): void {
		if (this.visible !== visible) {
			this.visible = visible;
			this.updateSubscription();
		}
	}

	private updateSubscription(): void {
		this.modelStore.clear();
		this.requestId = undefined;
		this.active.clear();
		const model = this.model;
		if (model && this.visible) {
			this.modelStore.add(model.onDidChangeDialog(request => this.show(model, request)));
		}
	}

	private show(model: IBrowserViewModel, request: IBrowserViewDialog | undefined): void {
		if (request && this.requestId === request.requestId) {
			return;
		}
		this.active.clear();
		this.requestId = request?.requestId;
		if (!request) {
			return;
		}
		const store = new DisposableStore();
		this.active.value = store;
		const cancellation = new CancellationTokenSource();
		const token = cancellation.token;
		store.add(toDisposable(() => cancellation.dispose(true)));
		const showDialog = async (): Promise<IBrowserViewDialogResponse> => {
			const origin = URL.parse(request.origin);
			if (request.type !== 'login') {
				const options = {
					type: 'info' as const,
					custom: true,
					token,
					message: origin && origin.origin !== 'null' && origin.origin === request.origin
						? localize('browser.dialog.website', "{0} says", request.origin)
						: localize('browser.dialog.embedded', "An embedded page says"),
					detail: request.message,
				};
				if (request.type === 'prompt') {
					const result = await this.dialogService.input({
						...options,
						primaryButton: localize('browser.dialog.ok', "OK"),
						inputs: [{ value: request.defaultPrompt, placeholder: localize('browser.dialog.response', "Response") }],
					});
					return result.confirmed ? { accept: true, promptText: result.values?.[0] ?? '' } : { accept: false };
				}
				if (request.type === 'alert') {
					await this.dialogService.prompt({ ...options });
					return { accept: true };
				}
				const result = await this.dialogService.confirm({
					...options,
					primaryButton: localize('browser.dialog.ok', "OK"),
				});
				return { accept: result.confirmed };
			}
			// Main verifies the requesting frame. Never accept a URL with a path or userinfo as an origin.
			if (!origin || origin.origin !== request.origin || (origin.protocol !== 'https:' && origin.protocol !== 'http:')) {
				return { accept: false };
			}
			if (origin.protocol === 'http:') {
				await this.dialogService.prompt({
					type: 'warning', custom: true, token,
					message: localize('browser.dialog.insecureSignIn', "Cannot sign in to {0}", origin.origin),
					detail: localize('browser.dialog.insecureCredentials', "This site uses HTTP. A username and password cannot be sent over an unencrypted connection."),
				});
				return { accept: false };
			}
			const result = await this.dialogService.input({
				type: 'warning',
				custom: true,
				token,
				message: localize('browser.dialog.signIn', "Sign in to {0}", origin.origin),
				detail: localize('browser.dialog.credentials', "This site requires a username and password."),
				primaryButton: localize('browser.dialog.login', "Log In"),
				inputs: [
					{ placeholder: localize('browser.dialog.username', "Username") },
					{ placeholder: localize('browser.dialog.password', "Password"), type: 'password' },
				],
			});
			return result.confirmed ? { accept: true, username: result.values?.[0], password: result.values?.[1] } : { accept: false };
		};
		const respond = (response: IBrowserViewDialogResponse) => {
			if (!token.isCancellationRequested && this.model === model && this.visible && this.requestId === request.requestId) {
				return model.respondToDialog(request.requestId, response);
			}
			return undefined;
		};
		// A failed UI must not leave the page waiting. Do not log site-provided values or credentials.
		void showDialog().then(respond, () => respond({ accept: false })).catch(() => this.logService.error('Failed to answer integrated browser dialog'));
	}
}
