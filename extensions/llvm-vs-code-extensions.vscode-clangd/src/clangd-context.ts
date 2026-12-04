/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import * as fs from 'fs';
import * as path from 'path';
import { spawn } from 'child_process';
import * as vscode from 'vscode';
import * as vscodelc from 'vscode-languageclient/node';

import {
  bundledCompilerPath,
  managedClangdArguments,
  managedClangdCompileCommand,
  managedClangdFallbackFlags
} from './becoder-toolchain';
import {
  reclassifyCallableVariables,
  type SemanticTokenLegend
} from './callable-semantic-tokens';
import * as inactiveRegions from './inactive-regions';
import * as install from './install';
import type { CompilerSettings } from '../../becoder.shared/node/compilerConfiguration';
import { ManagedDocumentRegistry } from './managedDocuments';
import { CurrentDocumentEdits } from './currentDocumentEdits';
import { labelDocumentSymbols } from './documentSymbols';
import { managedFormattingConfiguration } from './formatting';
import { ProgramRetirementError, retireProgram } from './currentProgram';

export const clangdDocumentSelector = [
  {scheme: 'file', language: 'c'},
  {scheme: 'file', language: 'cpp'},
  {notebookType: 'becoder-notebook', language: 'c'},
  {notebookType: 'becoder-notebook', language: 'cpp'},
];

export const approvedTextDocumentFeatureMethods = new Set([
  'textDocument/didOpen',
  'textDocument/didChange',
  'textDocument/didClose',
  'textDocument/didSave',
  'textDocument/completion',
  'textDocument/signatureHelp',
  'textDocument/hover',
  'textDocument/definition',
  'textDocument/declaration',
  'textDocument/typeDefinition',
  'textDocument/documentSymbol',
  'textDocument/documentHighlight',
  'textDocument/foldingRange',
  'textDocument/selectionRange',
  'textDocument/codeAction',
  'textDocument/references',
  'textDocument/rename',
  'textDocument/inlayHint',
  'textDocument/semanticTokens',
  'textDocument/formatting',
  'textDocument/rangeFormatting',
  'textDocument/onTypeFormatting'
]);

export const approvedStaticFeatureNames = new Set([
  'EnableEditsNearCursorFeature',
  'InactiveRegionsFeature',
  'ProgressFeature'
]);

function beCoderCompilerPath(clangdPath: string): string|undefined {
  if (process.platform === 'win32') {
    return bundledCompilerPath(clangdPath);
  }
  return vscode.workspace.getConfiguration('becoder.toolchain')
      .get<string>('compilerPath') || undefined;
}

function managedClangdEnvironment(
    clangdPath: string, compilerPath: string|undefined,
    globalStoragePath: string): Record<string, string>|undefined {
  if (process.platform !== 'win32') {
    return undefined;
  }

  const systemRoot = process.env['SystemRoot'] ?? process.env['windir'];
  if (!systemRoot) {
    throw new Error('Windows SystemRoot is unavailable.');
  }

  const environment: Record<string, string> = {};
  for (const name of [
    'SystemRoot', 'windir', 'SystemDrive', 'ComSpec', 'OS', 'PATHEXT',
    'PROCESSOR_ARCHITECTURE', 'NUMBER_OF_PROCESSORS'
  ]) {
    const value = process.env[name];
    if (value) {
      environment[name] = value;
    }
  }

  const temporaryDirectory = path.join(globalStoragePath, 'clangd-tmp');
  const managedUserRoot = path.join(globalStoragePath, 'clangd-user');
  const managedLocalAppData = path.join(managedUserRoot, 'AppData', 'Local');
  const managedAppData = path.join(managedUserRoot, 'AppData', 'Roaming');
  const managedConfig = path.join(managedUserRoot, '.config');
  for (const directory of [
    temporaryDirectory, managedLocalAppData, managedAppData, managedConfig
  ]) {
    fs.mkdirSync(directory, {recursive: true});
  }

  environment['TEMP'] = temporaryDirectory;
  environment['TMP'] = temporaryDirectory;
  environment['USERPROFILE'] = managedUserRoot;
  environment['HOMEDRIVE'] = path.parse(managedUserRoot).root.slice(0, 2);
  environment['HOMEPATH'] = managedUserRoot.slice(2);
  environment['LOCALAPPDATA'] = managedLocalAppData;
  environment['APPDATA'] = managedAppData;
  environment['HOME'] = managedUserRoot;
  environment['XDG_CONFIG_HOME'] = managedConfig;
  environment['PATH'] = [
    path.dirname(clangdPath),
    compilerPath ? path.dirname(compilerPath) : undefined,
    path.join(systemRoot, 'System32')
  ].filter((entry): entry is string => Boolean(entry)).join(path.delimiter);
  return environment;
}

export class ClangdLanguageClient extends vscodelc.LanguageClient {
  override registerFeature(
      feature: vscodelc.StaticFeature|vscodelc.DynamicFeature<any>): void {
    const registrationMethod =
        (feature as {registrationType?: {method?: string}})
            .registrationType?.method;
    if (!registrationMethod &&
        !approvedStaticFeatureNames.has(feature.constructor.name)) {
      return;
    }
    if (registrationMethod?.startsWith('textDocument/') &&
        !approvedTextDocumentFeatureMethods.has(registrationMethod)) {
      return;
    }
    if (registrationMethod?.startsWith('workspace/') ||
        registrationMethod?.startsWith('notebookDocument/')) {
      return;
    }
    super.registerFeature(feature);
  }
}

class EnableEditsNearCursorFeature implements vscodelc.StaticFeature {
  initialize() {}
  fillClientCapabilities(capabilities: vscodelc.ClientCapabilities): void {
    const completionCapabilities: any = capabilities.textDocument?.completion;
    completionCapabilities.editsNearCursor = true;
  }
  getState(): vscodelc.FeatureState { return {kind: 'static'}; }
  clear() {}
}

const stopHandlers = new WeakMap<ClangdContext, () => Promise<void>>();
const pendingStops = new WeakMap<ClangdContext, Promise<void>>();
const processClosures = new WeakMap<ClangdLanguageClient, () => Promise<void>>();

interface ManagedDocumentConfiguration {
  settings: {
    compilationDatabaseChanges: Record<string, {
      workingDirectory: string;
      compilationCommand: string[];
    }>;
  };
}

export interface ManagedProgram {
  readonly document: vscode.TextDocument;
  readonly registry: ManagedDocumentRegistry;
  readonly settings: CompilerSettings;
  readonly baseDirectory?: string;
  readonly serverGeneration: number;
}

export async function configureManagedDocumentBeforeOpen(
    document: Pick<vscode.TextDocument, 'uri'|'languageId'>,
    compilerPath: string|undefined, fallbackFlags: readonly string[],
    sendConfiguration: (configuration: ManagedDocumentConfiguration) =>
        Promise<void>,
    openDocument: () => Promise<void>, settings?: CompilerSettings,
    baseDirectory?: string): Promise<void> {
  if (compilerPath && document.uri.scheme === 'file') {
    await sendConfiguration({
      settings: {
        compilationDatabaseChanges: {
          [document.uri.fsPath]: managedClangdCompileCommand(
              document.uri.fsPath, document.languageId, compilerPath,
              fallbackFlags, settings, baseDirectory)
        }
      }
    });
  }
  await openDocument();
}

export async function stopClangdContext(context: ClangdContext): Promise<void> {
  const pending = pendingStops.get(context);
  if (pending) {
    await pending;
    return;
  }
  const stop = stopHandlers.get(context);
  if (!stop) {
    return;
  }
  const stopping = stop();
  pendingStops.set(context, stopping);
  await stopping;
}

export class ClangdContext implements vscode.Disposable {
  static async create(globalStoragePath: string,
                      outputChannel: vscode.OutputChannel,
                      program: ManagedProgram, signal: AbortSignal, onUnexpectedStop: () => void): Promise<ClangdContext> {
    const clangdPath = install.activate(globalStoragePath);
    if (!clangdPath) {
      throw new Error('Bundled clangd is unavailable.');
    }
    const compilerPath = beCoderCompilerPath(clangdPath);
    if (process.platform === 'win32' &&
        (!fs.existsSync(clangdPath) || !compilerPath ||
         !fs.existsSync(compilerPath))) {
      vscode.window.showErrorMessage(
          'BeCoder bundled clangd or GCC is unavailable. The built-in language service was not started.');
      throw new Error('Bundled compiler is unavailable.');
    }

    fs.mkdirSync(globalStoragePath, {recursive: true});
    const privateDirectory = fs.mkdtempSync(path.join(globalStoragePath, 'program-'));
    const protocolUri = vscode.Uri.file(path.join(privateDirectory, program.document.languageId === 'c' ? 'program.c' : 'program.cpp'));
    fs.writeFileSync(path.join(privateDirectory, '.clang-format'), managedFormattingConfiguration(program.document, program.baseDirectory), {flag: 'wx'});
    program.registry.bindProtocolUri(protocolUri.toString());
    const client = ClangdContext.createClient(
        clangdPath, compilerPath, outputChannel, globalStoragePath, program, protocolUri, signal);
    const context = new ClangdContext(client, program, privateDirectory, outputChannel);
    context.disposables.push(client.onDidChangeState(event => {
      if (event.oldState === vscodelc.State.Running && event.newState === vscodelc.State.Stopped && !context.stopping && !signal.aborted) { onUnexpectedStop(); }
    }));
    try { await client.start(); return context; }
    catch (error) {
      try { await context.stop(); }
      catch (retirementError) { throw new ProgramRetirementError(retirementError, error); }
      throw error;
    }
  }

  private static createClient(
      clangdPath: string, compilerPath: string|undefined,
      outputChannel: vscode.OutputChannel,
      globalStoragePath: string, program: ManagedProgram,
      protocolUri: vscode.Uri, signal: AbortSignal): ClangdLanguageClient {
    const environment = managedClangdEnvironment(
        clangdPath, compilerPath, globalStoragePath);
    let retireProcess = async () => {};
    const serverOptions: vscodelc.ServerOptions = () => new Promise((resolve, reject) => {
      const child = spawn(clangdPath, managedClangdArguments(), {
        cwd: program.baseDirectory ?? globalStoragePath,
        windowsHide: true,
        ...(environment ? {env: environment} : {})
      });
      // LanguageClient.stop() completes the protocol shutdown, then checks the
      // child later. Do not start the next program until this child really closes.
      const processClosed = new Promise<void>(resolve => child.once('close', () => resolve()));
      retireProcess = async () => {
        let onError!: (error: Error) => void;
        const failed = new Promise<never>((_resolve, reject) => {
          onError = reject;
          child.once('error', onError);
        });
        try {
          // A false kill result can mean the process is already exiting.
          if (child.exitCode === null && child.signalCode === null) { child.kill(); }
          await Promise.race([processClosed, failed]);
        } finally { child.removeListener('error', onError); }
      };
      child.once('spawn', () => resolve(child));
      child.once('error', reject);
    });
    const fallbackFlags = process.platform === 'win32' && compilerPath
        ? managedClangdFallbackFlags(compilerPath)
        : [];
    const registry = program.registry;
    let markOpened!: () => void;
    const opened = new Promise<void>(resolve => { markOpened = resolve; });
    const abortOpen = () => markOpened();
    signal.addEventListener('abort', abortOpen, {once: true});
    void opened.then(() => signal.removeEventListener('abort', abortOpen));
    const guard = async <T>(document: vscode.TextDocument, token: vscode.CancellationToken, request: () => vscode.ProviderResult<T>): Promise<T | undefined> => {
      const snapshot = registry.capture(document, program.serverGeneration);
      if (!snapshot || token.isCancellationRequested) { return undefined; }
      let cancel!: vscode.Disposable;
      await Promise.race([opened, new Promise<void>(resolve => { cancel = token.onCancellationRequested(resolve); })]).finally(() => cancel.dispose());
      if (signal.aborted || token.isCancellationRequested || !registry.isCurrent(snapshot)) { return undefined; }
      const value = await request();
      return !token.isCancellationRequested && registry.isCurrent(snapshot) ? value ?? undefined : undefined;
    };
    const completions = new WeakMap<vscode.CompletionItem, ReturnType<ManagedDocumentRegistry['capture']>>();

    const reclassifySemanticTokens = (
        document: vscode.TextDocument,
        tokens: vscode.SemanticTokens): vscode.SemanticTokens => {
      const provider = client.initializeResult?.capabilities.semanticTokensProvider;
      if (!provider || typeof provider === 'boolean') {
        return tokens;
      }
      const data = reclassifyCallableVariables(
          document.getText(), tokens.data, provider.legend as SemanticTokenLegend);
      return data === tokens.data ? tokens :
                                    new vscode.SemanticTokens(data, tokens.resultId);
    };
    const clientOptions: vscodelc.LanguageClientOptions = {
      documentSelector: clangdDocumentSelector,
      uriConverters: {
        code2Protocol: uri => registry.toProtocolUri(uri.toString()),
        protocol2Code: uri => vscode.Uri.parse(registry.toSourceUri(uri))
      },
      initializationOptions: {fallbackFlags},
      outputChannel,
      revealOutputChannelOn: vscodelc.RevealOutputChannelOn.Never,
      middleware: {
        didOpen: async (document, next) => {
          if (document !== program.document || !registry.capture(document, program.serverGeneration)) { return; }
          await configureManagedDocumentBeforeOpen(
            {uri: protocolUri, languageId: document.languageId}, compilerPath, fallbackFlags,
            configuration => client.sendNotification(vscodelc.DidChangeConfigurationNotification.type, configuration),
            async () => { if (registry.capture(document, program.serverGeneration)) { await next(document); markOpened(); } },
            program.settings, program.baseDirectory ?? globalStoragePath);
        },
        didChange: (event, next) => event.document === program.document && registry.capture(event.document, program.serverGeneration) ? next(event) : Promise.resolve(),
        didSave: (document, next) => document === program.document && registry.capture(document, program.serverGeneration) ? next(document) : Promise.resolve(),
        didClose: (document, next) => document === program.document ? next(document) : Promise.resolve(),
        provideHover: (document, position, token, next) => guard(document, token, () => next(document, position, token)),
        provideSignatureHelp: (document, position, context, token, next) => guard(document, token, () => next(document, position, context, token)),
        provideDefinition: (document, position, token, next) => guard(document, token, () => next(document, position, token)),
        provideDeclaration: (document, position, token, next) => guard(document, token, () => next(document, position, token)),
        provideTypeDefinition: (document, position, token, next) => guard(document, token, () => next(document, position, token)),
        provideReferences: (document, position, context, token, next) => guard(document, token, async () =>
          (await next(document, position, context, token))?.filter(location => location.uri.toString() === document.uri.toString())),
        provideDocumentHighlights: (document, position, token, next) => guard(document, token, () => next(document, position, token)),
        provideFoldingRanges: (document, context, token, next) => guard(document, token, () => next(document, context, token)),
        provideSelectionRanges: (document, positions, token, next) => guard(document, token, () => next(document, positions, token)),
        provideDocumentSymbols: (document, token) => guard(document, token, async () => {
          const symbols = await client.sendRequest(vscodelc.DocumentSymbolRequest.type, {textDocument: client.code2ProtocolConverter.asTextDocumentIdentifier(document)}, token);
          if (!symbols?.length) { return []; }
          return 'selectionRange' in symbols[0]
            ? client.protocol2CodeConverter.asDocumentSymbols(labelDocumentSymbols(symbols as vscodelc.DocumentSymbol[]), token)
            : client.protocol2CodeConverter.asSymbolInformations(symbols as vscodelc.SymbolInformation[], token);
        }),
        prepareRename: (document, position, token, next) => guard(document, token, () => next(document, position, token)),
        provideRenameEdits: (document, position, name, token) => guard(document, token, () => edits.rename(document, position, name, token)),
        provideCodeActions: (document, range, context, token) => guard(document, token, () => edits.provide(document, range, context, token)),
        resolveCodeAction: (item, token) => edits.resolve(item, token),
        handleDiagnostics: (uri, _diagnostics, next) => next(uri, []),
        provideInlayHints: (document, range, token, next) => {
          const enabled = vscode.workspace
                              .getConfiguration(
                                  'becoder.inlayHints', document.uri)
                              .get<boolean>('enabled', false);
          return enabled ? guard(document, token, () => next(document, range, token)) : [];
        },
        provideDocumentSemanticTokens: async (document, token, next) => {
          const tokens = await guard(document, token, () => next(document, token));
          return tokens ? reclassifySemanticTokens(document, tokens) : tokens;
        },
        provideDocumentSemanticTokensEdits: async (
            document, _previousResultId, token, _next) => {
          return guard(document, token, async () => {
          const result = await client.sendRequest(
              vscodelc.SemanticTokensRequest.type, {
                textDocument:
                    client.code2ProtocolConverter.asTextDocumentIdentifier(
                        document)
              }, token);
          const tokens = await client.protocol2CodeConverter.asSemanticTokens(
              result, token);
          return tokens ? reclassifySemanticTokens(document, tokens) : tokens;
          });
        },
        provideCompletionItem: async (document, position, context, token,
                                      next) => {
          const snapshot = registry.capture(document, program.serverGeneration);
          if (!snapshot) { return undefined; }
          const provided = await guard(document, token, () => next(document, position, context, token));
          if (!registry.isCurrent(snapshot) || token.isCancellationRequested) { return undefined; }
          const items = !provided ? [] :
              Array.isArray(provided) ? provided : provided.items;
          for (const item of items) {
            let prefix = '';
            if (item.range) {
              const start = item.range instanceof vscode.Range
                  ? item.range.start
                  : item.range.inserting.start;
              prefix = document.getText(new vscode.Range(start, position));
            }
            if (prefix) {
              item.filterText = `${prefix}_${item.filterText ?? item.label}`;
            }
            item.commitCharacters = [];
            item.additionalTextEdits = undefined;
            item.command = undefined;
            completions.set(item, snapshot);
            if (item.insertText instanceof vscode.SnippetString &&
                !item.command &&
                item.insertText.value.match(/[([{<,] ?\$\{?[01]\D/)) {
              item.command = {
                title: 'Signature help',
                command: 'editor.action.triggerParameterHints'
              };
            }
          }
          return new vscode.CompletionList(items, /*isIncomplete=*/ true);
        },
        resolveCompletionItem: async (item, token, next) => {
          const snapshot = completions.get(item);
          if (!snapshot || token.isCancellationRequested || !registry.isCurrent(snapshot)) { return item; }
          const resolved = await next(item, token);
          if (!resolved || token.isCancellationRequested || !registry.isCurrent(snapshot)) { return undefined; }
          resolved.additionalTextEdits = undefined;
          resolved.command = item.command?.command === 'editor.action.triggerParameterHints' ? item.command : undefined;
          return resolved;
        },
        provideDocumentFormattingEdits: (document, options, token, next) => guard(document, token, () => next(document, options, token)),
        provideDocumentRangeFormattingEdits: (document, range, options, token, next) => guard(document, token, () => next(document, range, options, token)),
        provideOnTypeFormattingEdits: (document, position, ch, options, token, next) => guard(document, token, () => next(document, position, ch, options, token))
      }
    };

    const client = new ClangdLanguageClient(
        'BeCoder C/C++ Intelligence', serverOptions, clientOptions);
    processClosures.set(client, () => retireProcess());
    // Let the close transition finish before our owner retires and replaces the
    // service. Calling LanguageClient.stop() from EPIPE races its close handler.
    client.clientOptions.errorHandler = { error: () => ({action: vscodelc.ErrorAction.Continue}), closed: () => ({action: vscodelc.CloseAction.DoNotRestart, handled: true}) };
    const edits = new CurrentDocumentEdits(client, registry, program.serverGeneration);
    editHandlers.set(client, edits);
    client.registerFeature(new EnableEditsNearCursorFeature);
    return client;
  }

  private stopping = false;
  private readonly disposables: vscode.Disposable[] = [];

  private constructor(readonly client: ClangdLanguageClient, readonly program: ManagedProgram, private readonly privateDirectory: string, outputChannel: vscode.OutputChannel) {
    inactiveRegions.activate(this);
    this.disposables.push(vscode.workspace.onDidChangeConfiguration(event => {
      if (!event.affectsConfiguration('becoder.inlayHints.enabled')) {
        return;
      }
      const feature = this.client.getFeature(vscodelc.InlayHintRequest.method);
      for (const editor of vscode.window.visibleTextEditors) {
        feature.getProvider(editor.document)?.onDidChangeInlayHints.fire();
      }
    }));
    stopHandlers.set(this, async () => {
      if (this.stopping) {
        return;
      }
      this.stopping = true;
      await retireProgram(() => this.client.stop(), async () => { await processClosures.get(this.client)?.(); }, async closed => {
        editHandlers.get(this.client)?.dispose();
        for (const disposable of this.disposables.splice(0)) { disposable.dispose(); }
        // Exact mkdtemp directory owned by this service lifetime, never a user path.
        if (closed) { await fs.promises.rm(this.privateDirectory, {recursive: true, force: true}); }
      }, error => outputChannel.appendLine(String(error)));
    });
  }

  executeAction(id: string): Promise<void> { return editHandlers.get(this.client)!.execute(id); }
  async stop(): Promise<void> { await stopClangdContext(this); }

  dispose(): void {
    for (const disposable of this.disposables) {
      disposable.dispose();
    }
    void stopClangdContext(this);
  }
}
const editHandlers = new WeakMap<ClangdLanguageClient, CurrentDocumentEdits>();
