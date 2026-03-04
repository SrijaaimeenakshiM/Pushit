import * as vscode from 'vscode';
import { validateGitUrl, sanitizeBranchName } from '../utils/sanitize';

/**
 * Ask for a GitHub remote URL. Only shown when no remote exists yet.
 */
export async function askRemoteUrl(): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title: 'PushIt — Add Remote',
    prompt: 'Enter your GitHub repository URL',
    placeHolder: 'https://github.com/username/repository.git',
    ignoreFocusOut: true,
    validateInput: (value) => {
      if (!value.trim()) {return 'URL is required';}
      if (!validateGitUrl(value)) {
        return 'Enter a valid Git URL (HTTPS or SSH). E.g. https://github.com/user/repo.git';
      }
      return null;
    },
  });
}

/**
 * Ask which files to stage. Shows current branch context.
 * Returns sanitized path string or '.' for all files.
 */
export async function askFilesToStage(): Promise<string | undefined> {
  const result = await vscode.window.showInputBox({
    title: 'PushIt — Files to Stage',
    prompt: 'Files to stage (space-separated paths, or "." for all)',
    placeHolder: 'Leave blank or enter "." to stage everything',
    value: '.',
    ignoreFocusOut: true,
  });
  if (result === undefined) {return undefined;}
  // Sanitize: only allow safe path characters
  if (!result.trim() || result.trim() === '.') {return '.';}
  const parts = result.trim().split(/\s+/);
  const safe = parts.filter(p => /^[a-zA-Z0-9._/\\-]+$/.test(p));
  return safe.length > 0 ? safe.join(' ') : '.';
}

/**
 * Ask for branch selection using QuickPick (existing branches + create new).
 * Falls back to text input if no branches exist yet.
 */
export async function askBranch(
  localBranches: string[],
  currentBranch: string | null,
  defaultBranch: string
): Promise<string | undefined> {
  const CREATE_NEW = '$(add) Create new branch...';
  const config = vscode.workspace.getConfiguration('pushit');
  const configDefault = config.get<string>('defaultBranch', 'main');

  // If no branches exist yet, go straight to text input
  if (localBranches.length === 0) {
    return askNewBranchName(defaultBranch || configDefault);
  }

  // Build QuickPick items — put current branch first
  const sorted = [...localBranches].sort((a, b) => {
    if (a === currentBranch) {return -1;}
    if (b === currentBranch) {return 1;}
    return a.localeCompare(b);
  });

  const items: vscode.QuickPickItem[] = [
    ...sorted.map(b => ({
      label: b,
      description: b === currentBranch ? '● current' : undefined,
      picked: b === currentBranch,
    })),
    { label: '', kind: vscode.QuickPickItemKind.Separator },
    { label: CREATE_NEW },
  ];

  const pick = await vscode.window.showQuickPick(items, {
    title: 'PushIt — Select Branch',
    placeHolder: 'Choose a branch to push to',
    ignoreFocusOut: true,
  });

  if (!pick) {return undefined;}
  if (pick.label === CREATE_NEW) {
    return askNewBranchName(configDefault);
  }
  return pick.label;
}

/**
 * Text input for creating a new branch name, with validation.
 */
async function askNewBranchName(defaultValue: string): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title: 'PushIt — New Branch Name',
    prompt: 'Enter new branch name',
    value: defaultValue,
    ignoreFocusOut: true,
    validateInput: (value) => {
      if (!value.trim()) {return 'Branch name is required';}
      if (!sanitizeBranchName(value.trim())) {
        return 'Invalid branch name. Use only letters, numbers, hyphens, underscores, dots, and slashes.';
      }
      return null;
    },
  });
}

/**
 * Ask for a commit message.
 */
export async function askCommitMessage(lastMessage?: string): Promise<string | undefined> {
  return vscode.window.showInputBox({
    title: 'PushIt — Commit Message',
    prompt: 'Enter your commit message',
    placeHolder: 'Describe what changed...',
    value: lastMessage ?? '',
    ignoreFocusOut: true,
    validateInput: (value) => {
      if (!value.trim()) {return 'Commit message cannot be empty';}
      if (value.trim().length > 72) {
        // Warning only (not blocking) — git accepts long messages
        return null;
      }
      return null;
    },
  });
}

/**
 * Confirmation dialog before executing the push.
 * Shows a full summary including diff stats.
 */
export async function confirmPush(opts: {
  filesToPush: string;
  branchName: string;
  commitMessage: string;
  lfsEnabled: boolean;
  diffStat: string | null;
  isNewRepo: boolean;
  isNewBranch: boolean;
}): Promise<boolean> {
  const { filesToPush, branchName, commitMessage, lfsEnabled, diffStat, isNewRepo, isNewBranch } = opts;

  const lines: string[] = [
    `📦 Files:    ${filesToPush}`,
    `🌿 Branch:   ${branchName}${isNewBranch ? '  (new)' : ''}`,
    `💬 Message:  ${commitMessage}`,
  ];

  if (diffStat) {
    lines.push(`📊 Changes:  ${diffStat}`);
  }
  if (lfsEnabled) {
    lines.push('🗄️  Git LFS:  Enabled');
  }
  if (isNewRepo) {
    lines.push('🆕 This will initialize a new repository.');
  }

  const detail = lines.join('\n');

  const choice = await vscode.window.showInformationMessage(
    'Ready to push to GitHub?',
    { modal: true, detail },
    'Push',
    'Cancel'
  );
  return choice === 'Push';
}

/**
 * LFS warning dialog — shown when large files are detected.
 */
export async function askEnableLfs(info: {
  extensions: Set<string>;
  exactFiles: string[];
  totalCount: number;
  totalSizeBytes: number;
  thresholdMb: number;
}): Promise<'enable' | 'cancel'> {
  const { extensions, exactFiles, totalCount, thresholdMb } = info;

  const extList = Array.from(extensions).join(', ');
  const fileList = exactFiles.slice(0, 5).join(', ') + (exactFiles.length > 5 ? '...' : '');

  const detail = [
    `Found ${totalCount} file(s) exceeding ${thresholdMb}MB.`,
    '',
    extList ? `Extensions: ${extList}` : '',
    fileList ? `Files: ${fileList}` : '',
    '',
    'GitHub rejects files over 100MB without Git LFS.',
    'Enable LFS to track these files automatically.',
  ].filter(Boolean).join('\n');

  const choice = await vscode.window.showWarningMessage(
    'Large files detected — enable Git LFS?',
    { modal: true, detail },
    'Enable LFS',
    'Cancel'
  );
  return choice === 'Enable LFS' ? 'enable' : 'cancel';
}