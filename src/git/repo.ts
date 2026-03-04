import * as fs from 'fs';
import * as path from 'path';
import { execAsync, execSafe } from '../utils/exec';

export interface RepoState {
  isGitRepo: boolean;
  hasRemote: boolean;
  currentBranch: string | null;
  localBranches: string[];
  hasUncommittedChanges: boolean;
  hasUnpushedCommits: boolean;
}

/**
 * Inspect the full state of a git repository.
 * All operations are async — never blocks the extension host.
 */
export async function inspectRepo(workspacePath: string): Promise<RepoState> {
  const gitDir = path.join(workspacePath, '.git');
  const isGitRepo = fs.existsSync(gitDir);

  if (!isGitRepo) {
    return {
      isGitRepo: false,
      hasRemote: false,
      currentBranch: null,
      localBranches: [],
      hasUncommittedChanges: false,
      hasUnpushedCommits: false,
    };
  }

  // Run checks concurrently — much faster than sequential
  const [remotesResult, branchResult, statusResult, branchListResult] = await Promise.all([
    execSafe('git remote', { cwd: workspacePath, timeout: 5000 }),
    execSafe('git branch --show-current', { cwd: workspacePath, timeout: 5000 }),
    execSafe('git status --porcelain', { cwd: workspacePath, timeout: 5000 }),
    execSafe('git branch', { cwd: workspacePath, timeout: 5000 }),
  ]);

  const hasRemote = (remotesResult?.stdout ?? '').trim().length > 0;
  const currentBranch = branchResult?.stdout.trim() || null;
  const hasUncommittedChanges = (statusResult?.stdout ?? '').trim().length > 0;

  // Parse local branches list
  const localBranches = (branchListResult?.stdout ?? '')
    .split('\n')
    .map(b => b.replace(/^\*\s*/, '').trim())
    .filter(Boolean);

  // Check for unpushed commits (only if we have a remote and branch)
  let hasUnpushedCommits = false;
  if (hasRemote && currentBranch) {
    const unpushedResult = await execSafe(
      `git log origin/${currentBranch}..HEAD --oneline`,
      { cwd: workspacePath, timeout: 5000 }
    );
    hasUnpushedCommits = (unpushedResult?.stdout ?? '').trim().length > 0;
  }

  return {
    isGitRepo,
    hasRemote,
    currentBranch,
    localBranches,
    hasUncommittedChanges,
    hasUnpushedCommits,
  };
}

/**
 * Check if a specific local branch exists.
 */
export async function localBranchExists(
  workspacePath: string,
  branchName: string
): Promise<boolean> {
  const result = await execSafe(
    `git show-ref --verify refs/heads/${branchName}`,
    { cwd: workspacePath, timeout: 5000 }
  );
  return result !== null;
}

/**
 * Check if a specific remote branch exists.
 * Uses ls-remote so it works even before the first fetch.
 */
export async function remoteBranchExists(
  workspacePath: string,
  remote: string,
  branchName: string
): Promise<boolean> {
  const result = await execSafe(
    `git ls-remote --heads ${remote} ${branchName}`,
    { cwd: workspacePath, timeout: 15000 }
  );
  return (result?.stdout ?? '').trim().length > 0;
}

/**
 * Get a human-readable diff stat summary for the confirmation dialog.
 * Returns null if no staged/unstaged changes.
 */
export async function getDiffStat(workspacePath: string): Promise<string | null> {
  // Try staged diff first
  let result = await execSafe('git diff --cached --stat HEAD', {
    cwd: workspacePath,
    timeout: 10000,
  });

  // Fall back to unstaged diff
  if (!result?.stdout.trim()) {
    result = await execSafe('git diff --stat', { cwd: workspacePath, timeout: 10000 });
  }

  const stat = result?.stdout.trim();
  if (!stat) {return null;}

  // Return just the summary line (last line)
  const lines = stat.split('\n');
  return lines[lines.length - 1].trim();
}

/**
 * Check if Git LFS is installed on the system.
 */
export async function isLfsInstalled(): Promise<boolean> {
  const result = await execSafe('git lfs version', { timeout: 5000 });
  return result !== null;
}

/**
 * Check if a file is gitignored.
 */
export async function isGitIgnored(
  workspacePath: string,
  filePath: string
): Promise<boolean> {
  const result = await execSafe(`git check-ignore "${filePath}"`, {
    cwd: workspacePath,
    timeout: 3000,
  });
  return result !== null;
}