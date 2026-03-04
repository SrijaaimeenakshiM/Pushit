import * as vscode from 'vscode';

let statusBarItem: vscode.StatusBarItem | undefined;

/**
 * Create and show the PushIt status bar button.
 * Shows current branch and a push icon.
 */
export function createStatusBar(context: vscode.ExtensionContext): void {
  const config = vscode.workspace.getConfiguration('pushit');
  if (!config.get<boolean>('showStatusBar', true)) {return;}

  statusBarItem = vscode.window.createStatusBarItem(
    vscode.StatusBarAlignment.Left,
    50
  );
  statusBarItem.command = 'pushit.push';
  statusBarItem.tooltip = 'PushIt: Push to GitHub (click to push)';
  statusBarItem.text = '$(cloud-upload) Push';
  statusBarItem.show();

  context.subscriptions.push(statusBarItem);

  // Update label to show current branch when git state changes
  updateStatusBarBranch();

  // Watch for workspace/git changes
  const watcher = vscode.workspace.createFileSystemWatcher('**/.git/HEAD');
  watcher.onDidChange(() => updateStatusBarBranch());
  watcher.onDidCreate(() => updateStatusBarBranch());
  context.subscriptions.push(watcher);
}

/**
 * Update the status bar to show the current git branch name.
 */
async function updateStatusBarBranch(): Promise<void> {
  if (!statusBarItem) {return;}

  try {
    const folders = vscode.workspace.workspaceFolders;
    if (!folders || folders.length === 0) {
      statusBarItem.text = '$(cloud-upload) Push';
      return;
    }

    // Read HEAD directly — faster than shelling out
    const fs = await import('fs');
    const path = await import('path');
    const headPath = path.join(folders[0].uri.fsPath, '.git', 'HEAD');

    if (!fs.existsSync(headPath)) {
      statusBarItem.text = '$(cloud-upload) Push';
      return;
    }

    const head = fs.readFileSync(headPath, 'utf-8').trim();
    const match = head.match(/^ref: refs\/heads\/(.+)$/);
    if (match) {
      statusBarItem.text = `$(cloud-upload) Push  $(git-branch) ${match[1]}`;
    } else {
      statusBarItem.text = '$(cloud-upload) Push';
    }
  } catch {
    statusBarItem.text = '$(cloud-upload) Push';
  }
}

export function disposeStatusBar(): void {
  statusBarItem?.dispose();
}