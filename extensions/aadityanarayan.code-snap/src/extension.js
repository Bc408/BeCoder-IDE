'use strict';

const vscode = require('vscode');
const path = require('path');
const { homedir } = require('os');
const { readHtml, writeFile, getSettings } = require('./util');

const getConfig = () => {
  const editorSettings = getSettings('editor', ['fontLigatures', 'tabSize']);
  const editor = vscode.window.activeTextEditor;
  if (editor) editorSettings.tabSize = editor.options.tabSize;

  const extensionSettings = getSettings('codesnap', [
    'backgroundColor',
    'boxShadow',
    'containerPadding',
    'roundedCorners',
    'showWindowControls',
    'showWindowTitle',
    'showLineNumbers',
    'realLineNumbers',
    'transparentBackground',
    'target',
    'shutterAction'
  ]);

  const selection = editor && editor.selection;
  const startLine = extensionSettings.realLineNumbers ? (selection ? selection.start.line : 0) : 0;

  let windowTitle = '';
  if (editor && extensionSettings.showWindowTitle) {
    const activeFileName = editor.document.uri.path.split('/').pop();
    windowTitle = `${vscode.workspace.name} - ${activeFileName}`;
  }

  return {
    ...editorSettings,
    ...extensionSettings,
    startLine,
    windowTitle
  };
};

const createPanel = (context) => {
  const panel = vscode.window.createWebviewPanel(
    'codesnap',
    'CodeSnap 📸',
    { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true },
    {
      enableScripts: true,
      localResourceRoots: [vscode.Uri.file(context.extensionPath)]
    }
  );
  return panel;
};

let lastUsedImageUri = vscode.Uri.file(path.resolve(homedir(), 'Desktop/code.png'));
const saveImage = async (data) => {
  const uri = await vscode.window.showSaveDialog({
    filters: { Images: ['png'] },
    defaultUri: lastUsedImageUri
  });
  lastUsedImageUri = uri;
  uri && writeFile(uri.fsPath, Buffer.from(data, 'base64'));
};

const hasOneSelection = (selections) =>
  selections && selections.length === 1 && !selections[0].isEmpty;

const runCommand = async (context) => {
  const panel = createPanel(context);
  let ready = false;
  let disposed = false;

  const update = async () => {
    if (!ready || disposed) return;
    await vscode.commands.executeCommand('editor.action.clipboardCopyWithSyntaxHighlightingAction');
    if (disposed) return;
    panel.webview.postMessage({ type: 'update', ...getConfig() });
  };

  const flash = () => panel.webview.postMessage({ type: 'flash' });

  const messageHandler = panel.webview.onDidReceiveMessage(async ({ type, data }) => {
    if (disposed) return;
    if (type === 'ready') {
      ready = true;
      const editor = vscode.window.activeTextEditor;
      if (editor && hasOneSelection(editor.selections)) await update();
    } else if (type === 'save') {
      flash();
      await saveImage(data);
    } else if (type === 'copied') {
      vscode.window.showInformationMessage(
        vscode.env.language.toLowerCase().startsWith('zh')
          ? '代码截图已复制到剪贴板，可直接粘贴。'
          : 'Code screenshot copied to clipboard. Ready to paste.'
      );
    } else if (type === 'copyFailed') {
      vscode.window.showErrorMessage(
        vscode.env.language.toLowerCase().startsWith('zh')
          ? '未能将代码截图复制到剪贴板，请重试。'
          : 'Could not copy the code screenshot to the clipboard. Please try again.'
      );
    } else {
      vscode.window.showErrorMessage(`CodeSnap 📸: Unknown shutterAction "${type}"`);
    }
  });

  const selectionHandler = vscode.window.onDidChangeTextEditorSelection(
    (e) => hasOneSelection(e.selections) && update()
  );
  panel.onDidDispose(() => {
    disposed = true;
    selectionHandler.dispose();
    messageHandler.dispose();
  });

  const html = await readHtml(
    path.resolve(context.extensionPath, 'webview/index.html'),
    panel
  );
  if (!disposed) panel.webview.html = html;
};

module.exports.activate = (context) =>
  context.subscriptions.push(
    vscode.commands.registerCommand('codesnap.start', () => runCommand(context))
  );
