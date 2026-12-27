/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { addDisposableListener } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { getWorkbenchContribution, IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IExtensionService } from '../../../services/extensions/common/extensions.js';
import { IWorkbenchLayoutService, Parts } from '../../../services/layout/browser/layoutService.js';
import { ILifecycleService } from '../../../services/lifecycle/common/lifecycle.js';
import { IStatusbarService } from '../../../services/statusbar/browser/statusbar.js';
import { IWebviewService } from '../../webview/browser/webview.js';
import { BeaconAuxiliaryWindow, registerBeaconSelectionIntents, restoreBeaconAuxiliary } from './beaconAuxiliaryWindow.js';
import './media/beaconAuxiliary.css';

class BeaconAuxiliaryContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.beaconAuxiliary';
	readonly host: BeaconAuxiliaryWindow;

	constructor(
		@IWorkbenchLayoutService layout: IWorkbenchLayoutService,
		@IWebviewService webviews: IWebviewService,
		@IContextKeyService contextKeys: IContextKeyService,
		@IExtensionService extensions: IExtensionService,
		@IStatusbarService statusbar: IStatusbarService,
		@IEditorService editors: IEditorService,
		@ILifecycleService lifecycle: ILifecycleService,
		@ICommandService commands: ICommandService
	) {
		super();
		const host = this.host = this._register(new BeaconAuxiliaryWindow({
			webviews, extensions, statusbar, contextKeys,
			layout: {
				container: layout.mainContainer,
				onChange: Event.any<unknown>(layout.onDidLayoutMainContainer, layout.onDidChangePartVisibility),
				area: () => {
					const { width, height } = layout.mainContainerDimension;
					const { top } = layout.mainContainerOffset;
					const bottom = layout.isVisible(Parts.STATUSBAR_PART, mainWindow) ? layout.getContainer(mainWindow, Parts.STATUSBAR_PART)?.offsetHeight ?? 0 : 0;
					return { top, width, height: height - top - bottom };
				}
			},
			hasFocus: () => mainWindow.document.hasFocus(),
			dispatch: action => {
				// A host restart must not reactivate the extension to deliver a stale close.
				const id = '_becoder.beacon.auxiliaryAction';
				if (CommandsRegistry.getCommand(id)) {
					void commands.executeCommand(id, action).catch(() => host.disposeWindow(action.instance));
				} else {
					host.disposeWindow(action.instance);
				}
			}
		}));
		const invalidate = () => host.invalidateIntent();
		for (const type of ['pointerdown', 'keydown', 'beforeinput', 'compositionstart']) {
			this._register(addDisposableListener(mainWindow, type, invalidate, true));
		}
		this._register(addDisposableListener(mainWindow, 'focusin', () => host.invalidateFocus(), true));
		this._register(addDisposableListener(mainWindow, 'blur', () => host.invalidateFocus()));
		this._register(editors.onDidActiveEditorChange(invalidate));
		this._register(extensions.onDidChangeExtensionsStatus(ids => {
			if (ids.some(id => id.value.toLowerCase() === 'becoder.beacon' && !extensions.getExtensionsStatus()[id.value]?.activationTimes)) {
				host.reset();
			}
		}));
		this._register(lifecycle.onWillShutdown(() => host.dispose()));
	}
}

registerWorkbenchContribution2(BeaconAuxiliaryContribution.ID, BeaconAuxiliaryContribution, { lazy: true });
const getHost = () => getWorkbenchContribution<BeaconAuxiliaryContribution>(BeaconAuxiliaryContribution.ID).host;

// Observe selection requests before the first invocation without eagerly creating
// a Webview, activating the extension or subscribing every window to input events.
class BeaconSelectionIntents extends Disposable implements IWorkbenchContribution {
	constructor(@ICommandService commands: ICommandService) {
		super();
		this._register(registerBeaconSelectionIntents(commands, getHost));
	}
}

registerWorkbenchContribution2('workbench.contrib.beaconSelectionIntents', BeaconSelectionIntents, WorkbenchPhase.BlockRestore);
CommandsRegistry.registerCommand('_becoder.beacon.auxiliary', (_accessor, input: unknown) => getHost().handle(input));
CommandsRegistry.registerCommand(restoreBeaconAuxiliary, () => getHost().restore());
