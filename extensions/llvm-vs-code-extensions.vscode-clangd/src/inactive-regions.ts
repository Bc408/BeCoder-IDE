import * as vscode from 'vscode';
import * as vscodelc from 'vscode-languageclient/node';

import {ClangdContext} from './clangd-context';

interface InactiveRegionsParams {
  textDocument: vscodelc.VersionedTextDocumentIdentifier;
  regions: vscodelc.Range[];
}

const notificationType =
    new vscodelc.NotificationType<InactiveRegionsParams>(
        'textDocument/inactiveRegions');

export function activate(context: ClangdContext): void {
  const feature = new InactiveRegionsFeature(context);
  context.client.registerFeature(feature);
  context.client.onNotification(
      notificationType, params => feature.handleNotification(params));
}

export class InactiveRegionsFeature implements vscodelc.StaticFeature {
  private readonly files = new Map<string, {version: number; ranges: vscode.Range[]}>();
  private readonly listeners: vscode.Disposable[] = [];
  private decorationType: vscode.TextEditorDecorationType|undefined;

  constructor(private readonly context: ClangdContext) {}

  fillClientCapabilities(capabilities: vscodelc.ClientCapabilities): void {
    if (capabilities.textDocument) {
      const textDocumentCapabilities = capabilities.textDocument as
          vscodelc.TextDocumentClientCapabilities&{
            inactiveRegionsCapabilities?: {inactiveRegions: boolean}
          };
      textDocumentCapabilities.inactiveRegionsCapabilities = {
        inactiveRegions: true
      };
    }
  }

  initialize(capabilities: vscodelc.ServerCapabilities): void {
    const serverCapabilities = capabilities as
        vscodelc.ServerCapabilities&{inactiveRegionsProvider?: boolean};
    if (!serverCapabilities.inactiveRegionsProvider) {
      return;
    }

    this.decorationType = vscode.window.createTextEditorDecorationType({
      isWholeLine: true,
      opacity: '0.55'
    });
    this.listeners.push(vscode.window.onDidChangeVisibleTextEditors(
        editors => editors.forEach(
					editor => this.applyHighlights(editor.document.uri.toString()))));
    this.listeners.push(vscode.workspace.onDidChangeTextDocument(event => {
      if (event.document === this.context.program.document) {
        this.files.delete(event.document.uri.toString());
        this.applyHighlights(event.document.uri.toString());
      }
    }));
  }

  handleNotification(params: InactiveRegionsParams): void {
    const document = this.context.program.document;
    const registry = this.context.program.registry;
    if (!registry.capture(document, this.context.program.serverGeneration) || params.textDocument.version !== document.version ||
        registry.toSourceUri(params.textDocument.uri) !== document.uri.toString()) { return; }
    const filePath = document.uri.toString();
    this.files.set(
        filePath,
        {version: document.version, ranges: params.regions.map(
            region => this.context.client.protocol2CodeConverter.asRange(
                region))});
    this.applyHighlights(filePath);
  }

  private applyHighlights(filePath: string): void {
    const entry = this.files.get(filePath);
    if (!this.decorationType) {
      return;
    }
    const program = this.context.program;
    const ranges = entry?.version === program.document.version && program.registry.capture(program.document, program.serverGeneration) ? entry.ranges : [];
    for (const editor of vscode.window.visibleTextEditors) {
      if (editor.document.uri.toString() === filePath) {
        editor.setDecorations(this.decorationType, ranges);
      }
    }
  }

  getState(): vscodelc.FeatureState {
    return {kind: 'static'};
  }

  clear(): void {
    this.decorationType?.dispose();
    for (const listener of this.listeners) {
      listener.dispose();
    }
    this.listeners.length = 0;
    this.files.clear();
  }
}
