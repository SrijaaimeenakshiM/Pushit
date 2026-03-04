import * as path from 'path';

/**
 * Sanitize and validate a git branch name.
 * Returns null if invalid.
 */
export function sanitizeBranchName(input: string): string | null {
  const trimmed = input.trim();
  // Git branch name rules: no spaces, no special chars except - _ / .
  // Cannot start/end with / or contain consecutive dots
  if (!/^[a-zA-Z0-9][a-zA-Z0-9/_.-]*[a-zA-Z0-9]$|^[a-zA-Z0-9]$/.test(trimmed)) {
    return null;
  }
  if (trimmed.includes('..') || trimmed.includes('//')) {
    return null;
  }
  return trimmed;
}

/**
 * Sanitize file paths for git add.
 * Only allows safe path characters. Returns '.' on empty/invalid.
 */
export function sanitizeFilePaths(input: string): string {
  if (!input || input.trim() === '' || input.trim() === '.') {
    return '.';
  }
  const parts = input.trim().split(/\s+/);
  const safe = parts.filter(p => /^[a-zA-Z0-9._/\\-]+$/.test(p));
  return safe.length > 0 ? safe.join(' ') : '.';
}

/**
 * Escape a string for use inside double-quoted shell arguments.
 * Works cross-platform (bash and powershell).
 */
export function shellEscape(str: string): string {
  // Remove any chars that could break out of quotes
  return str.replace(/[\\"$`]/g, '\\$&').replace(/\r?\n/g, ' ');
}

/**
 * Validate a GitHub/GitLab remote URL.
 * Accepts both HTTPS and SSH formats, with or without .git suffix.
 */
export function validateGitUrl(url: string): boolean {
  const trimmed = url.trim();
  // HTTPS: https://github.com/user/repo or https://github.com/user/repo.git
  const httpsPattern = /^https?:\/\/[\w.-]+(\.[\w.-]+)+(\/[\w./_-]+)(\.git)?$/;
  // SSH: git@github.com:user/repo.git
  const sshPattern = /^git@[\w.-]+:[\w./_-]+(\.git)?$/;
  return httpsPattern.test(trimmed) || sshPattern.test(trimmed);
}

/**
 * Normalize a path for the current OS to use in shell commands.
 */
export function normalizePath(p: string): string {
  if (process.platform === 'win32') {
    // Convert forward slashes to backslashes for Windows
    return p.replace(/\//g, '\\');
  }
  return p;
}

/**
 * Quote a path for safe shell use on the current OS.
 */
export function quotePath(p: string): string {
  if (process.platform === 'win32') {
    // PowerShell uses double quotes
    return `"${p.replace(/"/g, '`"')}"`;
  }
  // bash/zsh use single quotes (safest)
  return `'${p.replace(/'/g, "'\\''")}'`;
}

/**
 * Get a safe relative temp file path inside .git/
 */
export function getTempMsgPath(workspacePath: string): string {
  return path.join(workspacePath, '.git', 'PUSHIT_COMMIT_MSG');
}