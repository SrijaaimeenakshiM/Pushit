import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

import { inspectRepo, localBranchExists, remoteBranchExists, getDiffStat, isLfsInstalled } from './git/repo';
import { scanForLargeFiles, formatBytes } from './git/lfs';
import { buildPushScript, detectShell } from './git/script';
import { askRemoteUrl, askFilesToStage, askBranch, askCommitMessage, confirmPush, askEnableLfs } from './ui/prompts';
import { createStatusBar } from './ui/statusbar';

// ─── State keys for workspace memory ────────────────────────────────────────
const STATE_LAST_BRANCH = 'pushit.lastBranch';
const STATE_LAST_MESSAGE = 'pushit.lastMessage';
const STATE_LAST_FILES   = 'pushit.lastFiles';

// ─── Activation ─────────────────────────────────────────────────────────────

export function activate(context: vscode.ExtensionContext): void {
  console.log('PushIt: Extension activated.');

  // Status bar button
  createStatusBar(context);

  // Main push command
  const pushCmd = vscode.commands.registerCommand('pushit.push', async () => {
    await runPush(context, false);
  });

  // Quick push (re-use last settings)
  const quickPushCmd = vscode.commands.registerCommand('pushit.quickPush', async () => {
    await runPush(context, true);
  });

  context.subscriptions.push(pushCmd, quickPushCmd);
}

export function deactivate(): void {}

// ─── Main orchestration ──────────────────────────────────────────────────────

async function runPush(context: vscode.ExtensionContext, quick: boolean): Promise<void> {
  // ── 1. Validate workspace ──────────────────────────────────────────────────
  const workspaceFolders = vscode.workspace.workspaceFolders;
  if (!workspaceFolders || workspaceFolders.length === 0) {
    vscode.window.showErrorMessage('PushIt: No folder is open. Please open a project folder first.');
    return;
  }
  const workspacePath = workspaceFolders[0].uri.fsPath;

  // ── 2. Inspect repo (all async, concurrent) ────────────────────────────────
  const repoState = await vscode.window.withProgress(
    { location: vscode.ProgressLocation.Window, title: 'PushIt: Inspecting repository…' },
    () => inspectRepo(workspacePath)
  );

  // ── 3. Remote URL (first-time only) ───────────────────────────────────────
  let repoUrl = '';
  if (!repoState.hasRemote) {
    const url = await askRemoteUrl();
    if (!url) {return;} // user cancelled
    repoUrl = url.trim();
  }

  // ── 4. Load saved state for quick-push or defaults ────────────────────────
  const config   = vscode.workspace.getConfiguration('pushit');
  const savedBranch  = context.workspaceState.get<string>(STATE_LAST_BRANCH);
  const savedMessage = context.workspaceState.get<string>(STATE_LAST_MESSAGE);
  const savedFiles   = context.workspaceState.get<string>(STATE_LAST_FILES);
  const configDefaultBranch = config.get<string>('defaultBranch', 'main');

  // ── 5. Collect push parameters ────────────────────────────────────────────
  let filesToPush: string;
  let branchName: string;
  let commitMessage: string;

  if (quick && savedBranch && savedFiles && savedMessage) {
    // Quick push: reuse last settings with a confirmation
    filesToPush   = savedFiles;
    branchName    = savedBranch;
    commitMessage = savedMessage;
    vscode.window.showInformationMessage(
      `PushIt (Quick): files=${filesToPush} branch=${branchName}`
    );
  } else {
    // Full flow — ask user for each parameter
    const files = await askFilesToStage();
    if (files === undefined) {return;}
    filesToPush = files;

    const branch = await askBranch(
      repoState.localBranches,
      repoState.currentBranch,
      savedBranch ?? configDefaultBranch
    );
    if (!branch) {return;}
    branchName = branch;

    const message = await askCommitMessage(savedMessage);
    if (!message) {return;}
    commitMessage = message.trim() || 'Update';
  }

  // ── 6. Check branch existence (async, concurrent) ─────────────────────────
  const [localExists, remoteExists, diffStat] = await Promise.all([
    localBranchExists(workspacePath, branchName),
    (repoState.hasRemote || repoUrl)
      ? remoteBranchExists(workspacePath, repoState.hasRemote ? 'origin' : repoUrl, branchName)
      : Promise.resolve(false),
    getDiffStat(workspacePath),
  ]);

  // ── 7. LFS scan ───────────────────────────────────────────────────────────
  const lfsThreshold = config.get<number>('lfsThreshold', 90 * 1024 * 1024);

  const largeFileInfo = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'PushIt: Scanning for large files…',
      cancellable: false,
    },
    () => scanForLargeFiles(workspacePath, lfsThreshold)
  );

  let lfsEnabled = false;
  let lfsExtensions: string[] = [];
  let lfsExactFiles: string[] = [];

  if (largeFileInfo.totalCount > 0) {
    // Verify LFS is installed on the system
    const lfsReady = await isLfsInstalled();
    if (!lfsReady) {
      const choice = await vscode.window.showErrorMessage(
        `PushIt: ${largeFileInfo.totalCount} large file(s) detected but Git LFS is not installed.`,
        'Install Git LFS',
        'Continue Anyway',
        'Cancel'
      );
      if (choice === 'Install Git LFS') {
        vscode.env.openExternal(vscode.Uri.parse('https://git-lfs.com'));
        return;
      }
      if (choice === 'Cancel' || choice === undefined) {return;}
      // 'Continue Anyway' → skip LFS
    } else {
      const lfsChoice = await askEnableLfs({
        extensions:     largeFileInfo.extensions,
        exactFiles:     largeFileInfo.exactFiles,
        totalCount:     largeFileInfo.totalCount,
        totalSizeBytes: largeFileInfo.totalSizeBytes,
        thresholdMb:    Math.round(lfsThreshold / 1024 / 1024),
      });
      if (lfsChoice === 'cancel') {return;}
      if (lfsChoice === 'enable') {
        lfsEnabled    = true;
        lfsExtensions = Array.from(largeFileInfo.extensions);
        lfsExactFiles = largeFileInfo.exactFiles;
      }
    }
  }

  // ── 8. Confirm push ───────────────────────────────────────────────────────
  const confirmed = await confirmPush({
    filesToPush,
    branchName,
    commitMessage,
    lfsEnabled,
    diffStat,
    isNewRepo:    !repoState.isGitRepo,
    isNewBranch:  !localExists && !remoteExists,
  });
  if (!confirmed) {return;}

  // ── 9. Write commit message to temp file ──────────────────────────────────
  // Written BEFORE terminal opens so it's ready when the script runs.
  const tempMsgFile = path.join(workspacePath, '.git', 'PUSHIT_COMMIT_MSG');

  // If not a git repo yet, the .git dir won't exist — use OS temp dir instead
  const actualTempFile = repoState.isGitRepo
    ? tempMsgFile
    : path.join(os.tmpdir(), `pushit_msg_${Date.now()}.txt`);

  try {
    fs.writeFileSync(actualTempFile, commitMessage, { encoding: 'utf-8' });
  } catch (err) {
    vscode.window.showErrorMessage(`PushIt: Failed to write commit message file: ${err}`);
    return;
  }

  // ── 10. Build the push script ─────────────────────────────────────────────
  const shell = detectShell();

  const script = buildPushScript(
    {
      workspacePath,
      isGitRepo:           repoState.isGitRepo,
      hasRemote:           repoState.hasRemote,
      repoUrl,
      filesToPush,
      branchName,
      tempMsgFile:         actualTempFile,
      remoteBranchExists:  remoteExists,
      lfsEnabled,
      lfsExtensions,
      lfsExactFiles,
    },
    shell
  );

  // ── 11. Execute via terminal ──────────────────────────────────────────────
  // We use the terminal for two reasons:
  //   a) User can see real-time output (git push progress etc.)
  //   b) Interactive auth prompts (SSH passphrase, HTTPS password) work in terminal
  const terminal = vscode.window.createTerminal({
    name:            'PushIt',
    cwd:             workspacePath,
    shellPath:       getShellPath(shell),
    shellArgs:       getShellArgs(shell),
    isTransient:     false,
    iconPath:        new vscode.ThemeIcon('cloud-upload'),
    env:             buildEnv(),
  });

  terminal.show(false); // Don't steal focus from editor

  if (shell === 'powershell') {
    // Write with UTF-8 BOM — Windows PowerShell 5 requires BOM to read UTF-8 correctly
    const scriptFile = path.join(os.tmpdir(), `pushit_${Date.now()}.ps1`);
    const bom = Buffer.from([0xEF, 0xBB, 0xBF]); // UTF-8 BOM
    const content = Buffer.from(script, 'utf-8');
    fs.writeFileSync(scriptFile, Buffer.concat([bom, content]));
    terminal.sendText(`& '${scriptFile.replace(/'/g, "''")}'; Remove-Item -LiteralPath '${scriptFile.replace(/'/g, "''")}' -Force -ErrorAction SilentlyContinue`);
  } else {
    // Write to a .sh temp file and execute it
    const scriptFile = path.join(os.tmpdir(), `pushit_${Date.now()}.sh`);
    fs.writeFileSync(scriptFile, script, { encoding: 'utf-8', mode: 0o700 });
    terminal.sendText(`bash '${scriptFile.replace(/'/g, "'\\''")}'; rm -f '${scriptFile.replace(/'/g, "'\\''")}'`);
  }

  // ── 12. Save settings for next time ──────────────────────────────────────
  await Promise.all([
    context.workspaceState.update(STATE_LAST_BRANCH,  branchName),
    context.workspaceState.update(STATE_LAST_MESSAGE, commitMessage),
    context.workspaceState.update(STATE_LAST_FILES,   filesToPush),
  ]);
}

// ─── Shell helpers ───────────────────────────────────────────────────────────

/**
 * Get the absolute path to the appropriate shell executable.
 * Returns undefined to let VS Code use its default shell.
 */
function getShellPath(shell: 'bash' | 'powershell'): string | undefined {
  if (shell === 'powershell') {
    // Prefer PowerShell 7 (pwsh) over Windows PowerShell 5 (powershell.exe)
    // pwsh is cross-platform and has better Unicode/error handling
    const pwsh = process.platform === 'win32'
      ? 'C:\\Program Files\\PowerShell\\7\\pwsh.exe'
      : '/usr/bin/pwsh';
    if (fs.existsSync(pwsh)) {return pwsh;}
    return process.platform === 'win32' ? 'powershell.exe' : undefined;
  }

  // bash: prefer system bash
  for (const p of ['/bin/bash', '/usr/bin/bash', '/usr/local/bin/bash']) {
    if (fs.existsSync(p)) {return p;}
  }
  return undefined; // Let VS Code decide
}

function getShellArgs(shell: 'bash' | 'powershell'): string[] {
  if (shell === 'powershell') {
    return ['-NoProfile', '-NonInteractive'];
  }
  return ['--login']; // Ensures PATH includes homebrew, nvm, etc.
}

/**
 * Build environment variables for the terminal.
 * Ensures git is in PATH on all platforms.
 */
function buildEnv(): Record<string, string> {
  const env: Record<string, string> = {};

  if (process.platform === 'win32') {
    // Common Git for Windows install paths
    const gitPaths = [
      'C:\\Program Files\\Git\\bin',
      'C:\\Program Files\\Git\\usr\\bin',
      'C:\\Program Files (x86)\\Git\\bin',
    ];
    const existing = process.env.PATH ?? '';
    env['PATH'] = [...gitPaths, existing].join(';');
  } else {
    // macOS: add Homebrew and common tool paths
    const extraPaths = [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/usr/bin',
      '/bin',
    ];
    const existing = process.env.PATH ?? '';
    env['PATH'] = [...extraPaths, existing].join(':');
  }

  // Disable interactive git prompts that would hang the terminal
  // (user's credential helper will still work)
  env['GIT_TERMINAL_PROMPT'] = '1';

  return env;
}