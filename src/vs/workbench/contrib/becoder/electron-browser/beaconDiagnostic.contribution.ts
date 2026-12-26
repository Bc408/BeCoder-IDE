/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../base/common/network.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';
import { IRange } from '../../../../editor/common/core/range.js';
import { registerMarkerHoverAction } from '../../../../editor/contrib/hover/browser/markerHoverParticipant.js';
import { localize } from '../../../../nls.js';
import { beaconContextCommand } from '../../../../platform/beacon/common/beaconContext.js';
import { CommandsRegistry, ICommandService } from '../../../../platform/commands/common/commands.js';
import { IMarker, IMarkerService, MarkerSeverity } from '../../../../platform/markers/common/markers.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';

const analyzeDiagnostic = '_becoder.beacon.analyzeDiagnostic';

function toRange(range: IRange) {
	return { startLine: range.startLineNumber - 1, startColumn: range.startColumn - 1, endLine: range.endLineNumber - 1, endColumn: range.endColumn - 1 };
}

interface DiagnosticAction {
	readonly intent: number;
	readonly marker: IMarker;
	readonly language: string;
	readonly isCurrent: () => boolean;
	claimed: boolean;
}

export class BeaconDiagnosticContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.beaconDiagnostic';
	private readonly pending = new Map<string, DiagnosticAction>();

	constructor(
		@ICommandService private readonly commands: ICommandService,
		@IMarkerService private readonly markers: IMarkerService,
		@IEditorService private readonly editors: IEditorService,
		@INotificationService private readonly notifications: INotificationService
	) {
		super();
		this._register(registerMarkerHoverAction((editor, marker) => this.action(editor, marker)));
		this._register(CommandsRegistry.registerCommand('_becoder.beacon.claimDiagnostic', (_accessor, id: unknown) => {
			const entry = typeof id === 'string' && this.pending.get(id);
			if (!entry || entry.claimed) { return; }
			entry.claimed = true;
			if (!entry.isCurrent()) { return this.stale(); }
			const { marker, language, intent } = entry;
			return {
				intent, target: {
					uri: marker.resource.toString(), version: marker.modelVersionId, language, source: marker.source,
					severity: 0, // vscode.DiagnosticSeverity.Error, not MarkerSeverity.Error
					message: marker.message, range: toRange(marker),
					related: (marker.relatedInformation ?? []).map(note => ({ uri: note.resource.toString(), message: note.message, range: toRange(note) }))
				}
			};
		}));
		this._register(CommandsRegistry.registerCommand('_becoder.beacon.confirmDiagnostic', (_accessor, id: unknown) => {
			if (typeof id !== 'string') { return false; }
			const entry = this.pending.get(id);
			if (!entry?.claimed) { return false; }
			this.pending.delete(id);
			return entry.isCurrent();
		}));
	}

	private stale(): void {
		if (this._store.isDisposed) { return; }
		this.notifications.info(localize('beaconDiagnosticChanged', "This error has changed. Reopen the latest diagnostic to analyze it."));
	}

	private action(editor: ICodeEditor, marker: IMarker) {
		if (marker.owner !== 'BeCoder GCC' || marker.source !== 'BeCoder GCC' || marker.severity !== MarkerSeverity.Error
			|| editor.isSimpleWidget || editor.getOption(EditorOption.inDiffEditor)) { return; }
		const model = editor.getModel();
		if (!model || model.uri.scheme !== Schemas.file || !/\.(?:c|cc|cpp|cxx)$/i.test(model.uri.path) || model.uri.toString() !== marker.resource.toString()) { return; }
		const language = model.getLanguageId();
		if (language !== 'c' && language !== 'cpp') { return; }
		// Marker identity changes on every publication, even when all text and positions are identical.
		const isCurrent = () => !this._store.isDisposed && !model.isDisposed() && editor.getModel() === model
			&& model.getLanguageId() === language && model.getVersionId() === marker.modelVersionId
			&& this.editors.visibleTextEditorControls.includes(editor)
			&& this.markers.read({ owner: marker.owner, resource: marker.resource }).includes(marker);
		if (!isCurrent()) { return; }
		return {
			label: localize('beaconAnalyzeDiagnostic', "Analyze Error with Beacon"), commandId: analyzeDiagnostic,
			run: () => void this.dispatch(marker, language, isCurrent).catch(() => {
				if (!this._store.isDisposed) { this.notifications.info(localize('beaconDiagnosticUnavailable', "Beacon error analysis is unavailable.")); }
			})
		};
	}

	private async dispatch(marker: IMarker, language: string, isCurrent: () => boolean): Promise<void> {
		if (!isCurrent()) { return this.stale(); }
		const intent = await this.commands.executeCommand<number>('_becoder.beacon.auxiliary', { type: 'intent' });
		if (typeof intent !== 'number' || !Number.isSafeInteger(intent) || intent <= 0 || this._store.isDisposed) { return; }
		try {
			await this.commands.executeCommand(beaconContextCommand, 'checkPageAccess', { source: marker.resource.fsPath });
		} catch {
			if (this._store.isDisposed) { return; }
			this.notifications.info(localize('beaconDiagnosticExcluded', "This page is excluded from Beacon access."));
			return;
		}
		if (!isCurrent()) { return this.stale(); }
		const id = generateUuid();
		this.pending.set(id, { intent, marker, language, isCurrent, claimed: false });
		try {
			await this.commands.executeCommand(analyzeDiagnostic, id);
		} finally {
			this.pending.delete(id);
		}
	}

	override dispose(): void {
		this.pending.clear();
		super.dispose();
	}
}

registerWorkbenchContribution2(BeaconDiagnosticContribution.ID, BeaconDiagnosticContribution, WorkbenchPhase.BlockRestore);
