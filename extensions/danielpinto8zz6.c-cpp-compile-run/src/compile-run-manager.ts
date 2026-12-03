/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *---------------------------------------------------------------------------------------------
 *  Modifications Copyright (c) 2026 BeCoder contributors.
 *  Licensed under the GPL-3.0-or-later license. See LICENSE in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as path from 'path';
import * as vscode from 'vscode';

import { BcCommand, formatRunCommand, parseBcCommand, resolveCommandSource } from './bcCommand';
import { CommandHistory } from './bcLineEditor';
import { BcTerminal } from './bcTerminal';
import { BeCoderSource, PreparedSource, RunnerRequestError, bundledCompiler, exactInputPath, prepareActiveSource, prepareCommandSource, runnerSettings } from './compiler';
import { BeaconEvidence } from './beaconEvidence';
import { isRunRecordTooLarge } from '../../../src/vs/platform/beacon/common/beaconRunRecord';
import { RunnerLifecycle, RunnerPhase } from './runnerLifecycle';
import { finalizePublishedExecutable, RunnerExecutionResult, RunnerExecutor } from './runnerProcess';
import { presentRunnerResult } from './runnerPresentation';

const runnerName = 'BeCoder Runner';

type ActiveRequest = {
	cancelled: boolean;
	beaconActivity?: string;
	evidenceFailureReported?: boolean;
	runtimeActivity?: string;
	showExecutableRemoved?: boolean;
	exitCode?: number;
	readonly pseudoterminal: BcTerminal;
	readonly omitSuccessStatus: boolean;
};

class RunnerCancellationError extends Error { }

export class CompileRunManager implements vscode.Disposable {
	private readonly history = new CommandHistory();
	private readonly lifecycle = new RunnerLifecycle();
	private readonly executor: RunnerExecutor;
	private readonly trace = vscode.window.createOutputChannel('BeCoder Runner Trace', { log: true });
	private readonly terminalOpenListener: vscode.Disposable;
	private readonly terminalCloseListener: vscode.Disposable;
	private readonly activeTerminalListener: vscode.Disposable;
	private readonly pendingPseudoterminals = new Set<BcTerminal>();
	private readonly terminals = new Map<BcTerminal, vscode.Terminal>();
	private terminal: vscode.Terminal | undefined;
	private pseudoterminal: BcTerminal | undefined;
	private activeRequest: ActiveRequest | undefined;
	private disposed = false;

	constructor(private readonly context: vscode.ExtensionContext) {
		this.executor = new RunnerExecutor(context.globalStorageUri.fsPath);
		this.terminalOpenListener = vscode.window.onDidOpenTerminal(terminal => {
			const creationOptions = terminal.creationOptions;
			if (!Object.prototype.hasOwnProperty.call(creationOptions, 'pty')) {
				return;
			}
			const pseudoterminal = (creationOptions as { pty?: unknown }).pty;
			if (!(pseudoterminal instanceof BcTerminal) || !this.pendingPseudoterminals.delete(pseudoterminal)) {
				return;
			}
			this.trackTerminal(terminal, pseudoterminal);
		});
		this.terminalCloseListener = vscode.window.onDidCloseTerminal(terminal => {
			const pseudoterminal = this.findPseudoterminal(terminal);
			if (pseudoterminal) {
				this.handleTerminalClosed(terminal, pseudoterminal);
			}
		});
		this.activeTerminalListener = vscode.window.onDidChangeActiveTerminal(terminal => {
			if (!terminal) {
				return;
			}
			const pseudoterminal = this.findPseudoterminal(terminal);
			if (pseudoterminal) {
				this.selectTerminal(terminal, pseudoterminal);
			}
		});
	}

	provideTerminalProfile(): vscode.TerminalProfile {
		const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
			?? (vscode.window.activeTextEditor ? path.dirname(vscode.window.activeTextEditor.document.fileName) : process.cwd());
		const pseudoterminal = this.createPseudoterminal(cwd);
		this.pendingPseudoterminals.add(pseudoterminal);
		return new vscode.TerminalProfile({
			name: runnerName,
			pty: pseudoterminal,
			iconPath: new vscode.ThemeIcon('terminal'),
			isTransient: true
		});
	}

	async openPanel(): Promise<void> {
		const cwd = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath
			?? (vscode.window.activeTextEditor ? path.dirname(vscode.window.activeTextEditor.document.fileName) : process.cwd());
		const { terminal } = this.ensureTerminal(cwd);
		terminal.show(false);
	}

	async run(withInput: boolean): Promise<void> {
		const requestStartedAt = Date.now();
		const document = vscode.window.activeTextEditor?.document;
		const initialDirectory = document
			? path.dirname(document.fileName)
			: process.cwd();
		const { terminal, pseudoterminal } = this.ensureTerminal(getInitialCwd(initialDirectory));
		const request = this.beginRequest(pseudoterminal);
		if (!request) {
			return;
		}
		try {
			request.runtimeActivity = await this.beginRuntimeActivity();
			request.beaconActivity = await this.beginBeaconActivity(document?.uri.fsPath, request);
			const panelStartedAt = Date.now();
			terminal.show(false);
			const prepared = await prepareActiveSource(document);
			const panelReadyMs = await pseudoterminal.waitForOpen(panelStartedAt);
			this.throwIfCancelled(request);
			if (panelReadyMs === undefined) {
				throw new RunnerRequestError(
					'BeCoder Runner panel was closed before the request started.',
					vscode.l10n.t('BeCoder Runner panel was closed before the request started.')
				);
			}
			const commandText = formatRunCommand(prepared.source.path, pseudoterminal.cwd, withInput);
			const parsed = parseBcCommand(commandText);
			if (parsed.kind !== 'command' || parsed.command.kind !== 'run') {
				throw new Error('BeCoder generated an invalid internal Run command.');
			}
			pseudoterminal.echoCommand(commandText);
			await this.executeRun(commandText, parsed.command, prepared, requestStartedAt, Date.now() - requestStartedAt, panelReadyMs, pseudoterminal, request);
		} catch (error) {
			this.handleRequestError(error, request, pseudoterminal);
		} finally {
			try { await this.endBeaconActivity(request); }
			finally {
				try { await this.endRuntimeActivity(request); }
				finally { this.finishRequest(request); }
			}
		}
	}

	private async submitTypedCommand(text: string, pseudoterminal: BcTerminal): Promise<void> {
		if (!this.terminals.has(pseudoterminal) || this.disposed) {
			return;
		}
		const parsed = parseBcCommand(text);
		if (parsed.kind === 'empty') {
			pseudoterminal.finishCommand();
			return;
		}
		if (parsed.kind === 'error') {
			this.rejectUnsupportedCommand(pseudoterminal);
			return;
		}
		if (parsed.command.kind === 'clear') {
			this.history.record(text.trim());
			pseudoterminal.clearScreen();
			pseudoterminal.finishCommand(0);
			return;
		}
		if (parsed.command.kind === 'help') {
			this.history.record(text.trim());
			pseudoterminal.writeHelp();
			pseudoterminal.finishCommand(0);
			return;
		}
		const request = this.beginRequest(pseudoterminal);
		if (!request) {
			pseudoterminal.finishCommand(1);
			return;
		}
		const requestStartedAt = Date.now();
		try {
			request.runtimeActivity = await this.beginRuntimeActivity();
			const sourcePath = resolveCommandSource(parsed.command.source, pseudoterminal.cwd);
			request.beaconActivity = await this.beginBeaconActivity(sourcePath, request);
			const prepared = await prepareCommandSource(sourcePath);
			this.throwIfCancelled(request);
			await this.executeRun(text.trim(), parsed.command, prepared, requestStartedAt, Date.now() - requestStartedAt, 0, pseudoterminal, request);
		} catch (error) {
			this.handleRequestError(error, request, pseudoterminal);
		} finally {
			try { await this.endBeaconActivity(request); }
			finally {
				try { await this.endRuntimeActivity(request); }
				finally { this.finishRequest(request); }
			}
		}
	}

	private async beginRuntimeActivity(): Promise<string | undefined> {
		try { return await vscode.commands.executeCommand<string>('_becoder.beacon.context', 'beginRuntimeActivity'); }
		catch (error) { this.trace.warn('Beacon runtime tracking unavailable', error); return undefined; }
	}

	private async endRuntimeActivity(request: ActiveRequest): Promise<void> {
		if (!request.runtimeActivity) { return; }
		try { await vscode.commands.executeCommand('_becoder.beacon.context', 'endRuntimeActivity', { handle: request.runtimeActivity }); }
		catch (error) { this.trace.warn('Beacon runtime release unavailable', error); }
	}

	private async beginBeaconActivity(source: string | undefined, request: ActiveRequest): Promise<string | undefined> {
		if (!source) { return undefined; }
		try {
			const collectionScope = await vscode.commands.executeCommand('_becoder.beacon.context', 'captureCollectionScope');
			return await vscode.commands.executeCommand<string | undefined>('_becoder.beacon.context', 'beginActivity', { source, collectionScope });
		}
		catch (error) { this.reportEvidenceFailure(request, error); return undefined; }
	}

	private reportEvidenceFailure(request: ActiveRequest, error: unknown): void {
		if (request.evidenceFailureReported) { return; }
		request.evidenceFailureReported = true;
		const message = `Runner: ${String(error).includes('beacon-record-publication-uncertain')
			? vscode.l10n.t('Beacon could not confirm whether this run record was saved. Program execution is unaffected.')
			: isRunRecordTooLarge(error)
				? vscode.l10n.t('This run record exceeds 32 KB and was not saved to Beacon context. Program execution is unaffected.')
				: vscode.l10n.t('Beacon could not save this run evidence. Program execution is unaffected.')}`;
		try { void vscode.window.showWarningMessage(message); } catch { /* Observation cannot control execution. */ }
		try { this.trace.warn('Beacon run evidence unavailable', error); } catch { /* Optional diagnostics. */ }
		try { request.pseudoterminal.writeError(message); } catch { /* The terminal may already be closed. */ }
	}

	private async endBeaconActivity(request: ActiveRequest): Promise<void> {
		if (!request.beaconActivity) { return; }
		try { await vscode.commands.executeCommand('_becoder.beacon.context', 'endActivity', { handle: request.beaconActivity }); }
		catch (error) { this.trace.warn('Beacon activity release unavailable', error); }
	}

	private async executeRun(
		commandText: string,
		command: Extract<BcCommand, { kind: 'run' }>,
		prepared: PreparedSource,
		requestStartedAt: number,
		preCompileMs: number,
		panelReadyMs: number,
		pseudoterminal: BcTerminal,
		request: ActiveRequest
	): Promise<void> {
		const inputPath = command.withInput ? await exactInputPath(prepared.source) : undefined;
		this.throwIfCancelled(request);
		const compilerPath = bundledCompiler(this.context, prepared.source.language);
		this.history.record(commandText);
		pseudoterminal.setProgramInputEnabled(!command.withInput);
		pseudoterminal.setPtyInput(true);
		const evidence = new BeaconEvidence(request.beaconActivity, 'runner', (operation, input) => vscode.commands.executeCommand('_becoder.beacon.context', operation, input), error => this.reportEvidenceFailure(request, error));
		const result = await this.executor.execute({
			source: prepared.source,
			compilerPath,
			settings: runnerSettings(),
			inputPath,
			ptyDimensions: pseudoterminal.programDimensions,
			inputHelperPath: path.join(this.context.extensionPath, 'dist', 'runner-input.exe'),
			requestStartedAt,
			preCompileMs,
			panelReadyMs,
			saveMs: prepared.saveMs
		}, {
			evidence,
			write: text => pseudoterminal.writeProcessOutput(text),
			beforeProgramStart: () => { if (!request.omitSuccessStatus) { pseudoterminal.writeStatus('Compilation Successful, Running', 'success'); } },
			setPhase: phase => {
				if (!this.lifecycle.setPhase(phase)) {
					return;
				}
				pseudoterminal.setPhase(phase);
				if (phase === 'running') {
					const { cols, rows } = pseudoterminal.programDimensions;
					this.executor.resizeProgram(cols, rows);
				}
			}
		});
		if (result.status === 'cancelled' || request.cancelled || request.pseudoterminal !== pseudoterminal || !this.terminals.has(pseudoterminal) || this.disposed) {
			this.traceResult(prepared.source, command.withInput, result);
			return;
		}
		let finalResult = result;
		const presented = pseudoterminal.performWhileOpen(() => {
			finalResult = finalizePublishedExecutable(result, prepared.source.executablePath);
			const presentation = presentRunnerResult(finalResult);
			request.exitCode = presentation.exitCode;
			switch (presentation.outcome) {
				case 'run-complete':
					if (!request.omitSuccessStatus) { pseudoterminal.writeStatus('Run Complete', 'success'); }
					break;
				case 'runtime-error':
					pseudoterminal.writeStatus(`Runtime Error (exit code ${request.exitCode ?? 1})`, 'error');
					break;
				case 'runner-error': {
					const protocolMessage = finalResult.message ?? 'BeCoder Runner could not start the command.';
					const localizedMessage = finalResult.message ?? vscode.l10n.t('BeCoder Runner could not start the command.');
					pseudoterminal.writeError(protocolMessage);
					void vscode.window.showErrorMessage(localizedMessage);
					break;
				}
				case undefined:
					break;
			}
			if (presentation.flowFailure) {
				pseudoterminal.writeFlowFailure(presentation.flowFailure.title, presentation.flowFailure.description);
			}
			if (presentation.showExecutableRemoved) {
				request.showExecutableRemoved = true;
			}
		});
		if (!presented) {
			this.traceResult(prepared.source, command.withInput, result);
			return;
		}
		this.traceResult(prepared.source, command.withInput, finalResult);
	}

	private beginRequest(pseudoterminal: BcTerminal): ActiveRequest | undefined {
		if (!this.lifecycle.begin()) {
			this.rejectBusy();
			return undefined;
		}
		const setting = vscode.workspace.getConfiguration('becoder.runner').inspect<boolean>('omitSuccessStatus');
		const request = { cancelled: false, pseudoterminal, omitSuccessStatus: setting?.globalValue ?? setting?.defaultValue ?? false };
		this.activeRequest = request;
		pseudoterminal.setPhase('preparing');
		return request;
	}

	private throwIfCancelled(request: ActiveRequest): void {
		if (request.cancelled || request !== this.activeRequest) {
			throw new RunnerCancellationError();
		}
	}

	private handleRequestError(error: unknown, request: ActiveRequest, pseudoterminal: BcTerminal | undefined): void {
		if (request.cancelled || error instanceof RunnerCancellationError) {
			return;
		}
		const protocolMessage = error instanceof Error ? error.message : String(error);
		const localizedMessage = error instanceof RunnerRequestError ? error.localizedMessage : protocolMessage;
		request.exitCode = 1;
		pseudoterminal?.writeError(protocolMessage);
		void vscode.window.showErrorMessage(localizedMessage);
	}

	private finishRequest(request: ActiveRequest): void {
		if (request !== this.activeRequest) {
			return;
		}
		this.lifecycle.finish();
		this.activeRequest = undefined;
		if (!this.disposed && this.terminals.has(request.pseudoterminal)) {
			if (request.showExecutableRemoved && !request.cancelled && !request.omitSuccessStatus) { request.pseudoterminal.writeStatus('Executable Program Removed', 'success'); }
			request.pseudoterminal.setPhase('ready');
			request.pseudoterminal.setProgramInputEnabled(true);
			request.pseudoterminal.finishCommand(request.exitCode);
		}
	}

	private async cancelActive(pseudoterminal?: BcTerminal): Promise<void> {
		if (!this.lifecycle.busy || this.lifecycle.phase === 'cancelling') {
			return;
		}
		const request = this.activeRequest;
		if (!request) {
			return;
		}
		if (pseudoterminal && pseudoterminal !== request.pseudoterminal) {
			this.rejectBusy();
			return;
		}
		request.cancelled = true;
		request.exitCode = 1;
		this.lifecycle.setPhase('cancelling');
		request.pseudoterminal.setPhase('cancelling');
		await this.executor.cancel();
	}

	private ensureTerminal(cwd: string): { terminal: vscode.Terminal; pseudoterminal: BcTerminal } {
		if (this.terminal && !this.terminal.exitStatus && this.pseudoterminal) {
			return { terminal: this.terminal, pseudoterminal: this.pseudoterminal };
		}
		const pseudoterminal = this.createPseudoterminal(cwd);
		const terminal = vscode.window.createTerminal({
			name: runnerName,
			pty: pseudoterminal,
			iconPath: new vscode.ThemeIcon('terminal'),
			isTransient: true
		});
		this.trackTerminal(terminal, pseudoterminal);
		return { terminal, pseudoterminal };
	}

	private createPseudoterminal(cwd: string): BcTerminal {
		const pseudoterminal: BcTerminal = new BcTerminal(cwd, this.history, {
			phase: (): RunnerPhase => this.phaseFor(pseudoterminal),
			submit: command => void this.submitTypedCommand(command, pseudoterminal),
			cancel: () => void this.cancelActive(pseudoterminal),
			programInput: text => this.writeProgramInput(pseudoterminal, text),
			terminalResponse: text => {
				if (this.activeRequest?.pseudoterminal === pseudoterminal) {
					this.executor.writeProgramInput(text);
				}
			},
			resize: (cols, rows) => {
				if (this.activeRequest?.pseudoterminal === pseudoterminal) {
					this.executor.resizeProgram(cols, rows);
				}
			},
			busyAttempt: () => this.rejectBusy(),
			close: () => this.handlePseudoterminalClosed(pseudoterminal)
		});
		return pseudoterminal;
	}

	private phaseFor(pseudoterminal: BcTerminal): RunnerPhase {
		if (this.activeRequest?.pseudoterminal === pseudoterminal) {
			return this.lifecycle.phase;
		}
		return 'ready';
	}

	private writeProgramInput(pseudoterminal: BcTerminal, text: string): boolean {
		return this.activeRequest?.pseudoterminal === pseudoterminal
			&& this.lifecycle.phase === 'running'
			&& this.executor.writeProgramInput(text);
	}

	private trackTerminal(terminal: vscode.Terminal, pseudoterminal: BcTerminal): void {
		this.terminals.set(pseudoterminal, terminal);
		this.selectTerminal(terminal, pseudoterminal);
	}

	private selectTerminal(terminal: vscode.Terminal, pseudoterminal: BcTerminal): void {
		this.terminal = terminal;
		this.pseudoterminal = pseudoterminal;
	}

	private findPseudoterminal(terminal: vscode.Terminal): BcTerminal | undefined {
		for (const [pseudoterminal, candidate] of this.terminals) {
			if (candidate === terminal) {
				return pseudoterminal;
			}
		}
		return undefined;
	}

	private handleTerminalClosed(terminal: vscode.Terminal, pseudoterminal: BcTerminal): void {
		this.releaseTerminal(terminal, pseudoterminal);
	}

	private handlePseudoterminalClosed(pseudoterminal: BcTerminal): void {
		this.pendingPseudoterminals.delete(pseudoterminal);
		const terminal = this.terminals.get(pseudoterminal);
		if (terminal) {
			this.releaseTerminal(terminal, pseudoterminal);
		}
	}

	private releaseTerminal(terminal: vscode.Terminal, pseudoterminal: BcTerminal): void {
		if (!this.terminals.delete(pseudoterminal)) {
			return;
		}
		if (this.activeRequest?.pseudoterminal === pseudoterminal) {
			void this.cancelActive();
		}
		if (this.terminal !== terminal && this.pseudoterminal !== pseudoterminal) {
			return;
		}
		this.terminal = undefined;
		this.pseudoterminal = undefined;
		for (const [candidatePseudoterminal, candidateTerminal] of this.terminals) {
			if (!candidateTerminal.exitStatus) {
				this.selectTerminal(candidateTerminal, candidatePseudoterminal);
			}
		}
	}

	private rejectUnsupportedCommand(pseudoterminal: BcTerminal): void {
		const protocolMessage = 'BC accepts only run <source>, run <source> -WithInput, clear, and help. Use native PowerShell for system commands.';
		const localizedMessage = vscode.l10n.t(protocolMessage);
		pseudoterminal.writeError(protocolMessage);
		pseudoterminal.finishCommand(1);
		void vscode.window.showWarningMessage(localizedMessage);
	}

	private rejectBusy(): void {
		const message = vscode.l10n.t('BeCoder Runner is busy. Cancel the active request or wait for it to finish.');
		void vscode.window.showWarningMessage(message);
	}

	private traceResult(source: BeCoderSource, withInput: boolean, result: RunnerExecutionResult): void {
		this.trace.appendLine(JSON.stringify({
			source: source.path,
			withInput,
			status: result.status,
			exitCode: result.exitCode,
			publishedExecutable: result.publishedExecutable,
			executableRemoved: result.executableRemoved,
			cleanupFailed: result.cleanupFailed,
			cleanupIssues: result.cleanupIssues,
			targetExceeded: typeof result.timings.compileToRunStartMs === 'number' && result.timings.compileToRunStartMs > 2000,
			...result.timings
		}));
	}

	dispose(): void {
		this.disposed = true;
		if (this.activeRequest) {
			this.activeRequest.cancelled = true;
		}
		this.terminalOpenListener.dispose();
		this.terminalCloseListener.dispose();
		this.activeTerminalListener.dispose();
		void this.executor.cancel();
		const terminals = [...this.terminals.values()];
		this.pendingPseudoterminals.clear();
		this.terminals.clear();
		this.terminal = undefined;
		this.pseudoterminal = undefined;
		for (const terminal of terminals) {
			if (!terminal.exitStatus) {
				terminal.dispose();
			}
		}
		this.trace.dispose();
	}
}

function getInitialCwd(sourceDirectory: string): string {
	return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? sourceDirectory;
}
