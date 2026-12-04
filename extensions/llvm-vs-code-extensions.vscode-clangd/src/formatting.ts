import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';


function isPathInside(candidate: string, parent: string): boolean {
  const relative = path.relative(parent, candidate);
  return relative === '' ||
      (!relative.startsWith(`..${path.sep}`) && relative !== '..' &&
       !path.isAbsolute(relative));
}

function containsParentStyle(configPath: string): boolean {
  try {
    return /\bInheritParentConfig\b/i.test(
        fs.readFileSync(configPath, 'utf8'));
  } catch {
    return true;
  }
}

export function workspaceClangFormatForFile(
    filePath: string, workspacePath: string): string|undefined {
  const resolvedFile = path.resolve(filePath);
  const resolvedWorkspace = path.resolve(workspacePath);
  if (!isPathInside(resolvedFile, resolvedWorkspace)) {
    return undefined;
  }

  let directory = path.dirname(resolvedFile);
  while (isPathInside(directory, resolvedWorkspace)) {
    const dotConfig = path.join(directory, '.clang-format');
    const underscoreConfig = path.join(directory, '_clang-format');
    if (fs.existsSync(dotConfig)) {
      try {
        const realWorkspace = fs.realpathSync.native(resolvedWorkspace);
        const realConfig = fs.realpathSync.native(dotConfig);
        if (!isPathInside(realConfig, realWorkspace) ||
            containsParentStyle(dotConfig)) {
          return undefined;
        }
      } catch {
        return undefined;
      }
      return dotConfig;
    }
    if (fs.existsSync(underscoreConfig)) {
      return undefined;
    }
    if (directory === resolvedWorkspace) {
      break;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      break;
    }
    directory = parent;
  }
  return undefined;
}

/** Copy only the already approved style into the one private current-program directory. */
export function managedFormattingConfiguration(document: vscode.TextDocument, baseDirectory?: string): string {
  const source = document.uri.scheme === 'file' ? document.uri : baseDirectory ? vscode.Uri.file(path.join(baseDirectory, 'program.cpp')) : undefined;
  const folder = source && vscode.workspace.getWorkspaceFolder(source);
  const config = source && folder?.uri.scheme === 'file' ? workspaceClangFormatForFile(source.fsPath, folder.uri.fsPath) : undefined;
  return config ? fs.readFileSync(config, 'utf8') : 'BasedOnStyle: Google\n';
}
