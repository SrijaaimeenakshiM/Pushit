import * as path from 'path';

export interface ScriptOptions {
  workspacePath: string;
  isGitRepo: boolean;
  hasRemote: boolean;
  repoUrl: string;
  filesToPush: string;
  branchName: string;
  tempMsgFile: string;
  remoteBranchExists: boolean;
  lfsEnabled: boolean;
  lfsExtensions: string[];
  lfsExactFiles: string[];
}

export type ShellType = 'bash' | 'powershell';

/**
 * Detect the appropriate shell for the current OS.
 * On Windows, detect if we're in a bash-capable shell (Git Bash, WSL).
 */
export function detectShell(): ShellType {
  if (process.platform !== 'win32') {
    return 'bash';
  }
  // On Windows: check if SHELL env is set (Git Bash / WSL sets this)
  const shell = process.env.SHELL ?? '';
  if (shell.includes('bash') || shell.includes('zsh')) {
    return 'bash';
  }
  return 'powershell';
}

/**
 * Build a single, atomic shell script for the entire push operation.
 * Using one script (vs multiple sendText calls) eliminates race conditions.
 *
 * The script:
 *   1. Uses set -e (bash) or $ErrorActionPreference (PS) to stop on first error
 *   2. Cleans up the temp commit message file via trap/finally
 *   3. Handles unrelated histories gracefully
 *   4. Detects and reports auth errors with helpful messages
 */
export function buildPushScript(opts: ScriptOptions, shell: ShellType): string {
  if (shell === 'powershell') {
    return buildPowerShellScript(opts);
  }
  return buildBashScript(opts);
}

// ─── BASH (macOS / Linux / Git Bash on Windows) ────────────────────────────

function buildBashScript(opts: ScriptOptions): string {
  const {
    isGitRepo,
    hasRemote,
    repoUrl,
    filesToPush,
    branchName,
    tempMsgFile,
    remoteBranchExists,
    lfsEnabled,
    lfsExtensions,
    lfsExactFiles,
  } = opts;

  // Safely escape the temp file path for bash single-quote embedding
  const safeTempFile = tempMsgFile.replace(/'/g, "'\\''");

  const lines: string[] = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    '',
    '# ── Color helpers ──────────────────────────────────────────────────────',
    'RED="\\033[0;31m" GREEN="\\033[0;32m" YELLOW="\\033[0;33m" CYAN="\\033[0;36m" RESET="\\033[0m"',
    'info()    { echo -e "${CYAN}[PushIt]${RESET} $*"; }',
    'success() { echo -e "${GREEN}[PushIt] ✓${RESET} $*"; }',
    'warn()    { echo -e "${YELLOW}[PushIt] ⚠${RESET} $*"; }',
    'error()   { echo -e "${RED}[PushIt] ✗${RESET} $*" >&2; }',
    '',
    '# ── Cleanup: always remove temp commit-msg file ────────────────────────',
    `cleanup() { rm -f '${safeTempFile}' 2>/dev/null || true; }`,
    'trap cleanup EXIT',
    '',
    '# ── Error handler ───────────────────────────────────────────────────────',
    'handle_error() {',
    '  local exit_code=$?',
    '  local output="${1:-}"',
    '  if echo "$output" | grep -qiE "Authentication failed|Permission denied|could not read Username"; then',
    '    error "Authentication failed. Please check your GitHub credentials."',
    '    error "→ Run: git config --global credential.helper store"',
    '    error "→ Or set up an SSH key: https://docs.github.com/authentication"',
    '  elif echo "$output" | grep -qiE "Repository not found|does not exist"; then',
    '    error "Repository not found. Check the URL and your access permissions."',
    '  elif echo "$output" | grep -qiE "non-fast-forward|Updates were rejected"; then',
    '    error "Push rejected: remote has changes not in your local branch."',
    '    error "→ Run: git pull origin ' + branchName + ' --rebase"',
    '  else',
    '    error "Git operation failed (exit code: $exit_code)"',
    '    [ -n "$output" ] && error "Details: $output"',
    '  fi',
    '  exit $exit_code',
    '}',
    '',
  ];

  // ── Step 1: Init ──────────────────────────────────────────────────────────
  if (!isGitRepo) {
    lines.push('info "Initializing Git repository..."');
    lines.push('git init');
    lines.push('success "Git initialized."');
    lines.push('');
  }

  // ── Step 2: Add remote ────────────────────────────────────────────────────
  if (!hasRemote && repoUrl) {
    lines.push(`info "Adding remote origin..."`);
    lines.push(`git remote add origin '${repoUrl}'`);
    lines.push('success "Remote origin added."');
    lines.push('');
  }

  // ── Step 3: LFS setup ────────────────────────────────────────────────────
  if (lfsEnabled) {
    lines.push('info "Setting up Git LFS..."');
    lines.push('git lfs install');
    for (const ext of lfsExtensions) {
      lines.push(`git lfs track '${ext}'`);
      lines.push(`success "LFS tracking: ${ext}"`);
    }
    for (const file of lfsExactFiles) {
      lines.push(`git lfs track '${file}'`);
      lines.push(`success "LFS tracking: ${file}"`);
    }
    lines.push('git add .gitattributes');
    lines.push('');
  }

  // ── Step 4: Checkout branch ──────────────────────────────────────────────
  lines.push(`info "Switching to branch '${branchName}'..."`);
  lines.push(`git checkout -B '${branchName}'`);
  lines.push('');

  // ── Step 5: Pull (only if remote branch exists) ───────────────────────────
  if (remoteBranchExists) {
    lines.push(`info "Pulling remote changes from '${branchName}'..."`);
    lines.push(`pull_output=$(git pull origin '${branchName}' 2>&1) && {`);
    lines.push(`  success "Pull successful."`);
    lines.push(`} || {`);
    lines.push(`  pull_exit=$?`);
    lines.push(`  if echo "$pull_output" | grep -q "refusing to merge unrelated histories"; then`);
    lines.push(`    warn "Unrelated histories detected (new repo with README?). Merging safely..."`);
    lines.push(`    merge_out=$(git pull origin '${branchName}' --allow-unrelated-histories --no-edit 2>&1) || {`);
    lines.push(`      error "Merge conflict detected. Please resolve manually:"`);
    lines.push(`      error "  1. git status  (see conflicting files)"`);
    lines.push(`      error "  2. Edit the conflicting files"`);
    lines.push(`      error "  3. git add <resolved-files>"`);
    lines.push(`      error "  4. git commit"`);
    lines.push(`      error "  5. Re-run PushIt"`);
    lines.push(`      exit 1`);
    lines.push(`    }`);
    lines.push(`    success "Remote histories merged."`);
    lines.push(`  else`);
    lines.push(`    handle_error "$pull_output"`);
    lines.push(`  fi`);
    lines.push(`}`);
    lines.push('');
  } else {
    lines.push('info "New remote branch — skipping pull."');
    lines.push('');
  }

  // ── Step 6: Stage files ───────────────────────────────────────────────────
  lines.push(`info "Staging files: ${filesToPush}"`);
  lines.push(`git add -- ${filesToPush}`);
  lines.push('');

  // ── Step 7: Commit ────────────────────────────────────────────────────────
  lines.push('info "Committing..."');
  lines.push(`commit_out=$(git commit -F '${safeTempFile}' 2>&1) || {`);
  lines.push(`  if echo "$commit_out" | grep -q "nothing to commit"; then`);
  lines.push(`    warn "Nothing new to commit. Pushing existing commits..."`);
  lines.push(`  else`);
  lines.push(`    handle_error "$commit_out"`);
  lines.push(`  fi`);
  lines.push(`}`);
  lines.push('');

  // ── Step 8: Push ─────────────────────────────────────────────────────────
  lines.push(`info "Pushing to GitHub (branch: ${branchName})..."`);
  const pushFlags = remoteBranchExists ? '' : '-u ';
  lines.push(`push_out=$(git push ${pushFlags}origin '${branchName}' 2>&1) || handle_error "$push_out"`);
  lines.push('');
  lines.push(`success "Successfully pushed to '${branchName}'!"`);
  lines.push('echo ""');

  return lines.join('\n');
}

// ─── POWERSHELL (Windows without Git Bash) ──────────────────────────────────

function buildPowerShellScript(opts: ScriptOptions): string {
  const {
    isGitRepo,
    hasRemote,
    repoUrl,
    filesToPush,
    branchName,
    tempMsgFile,
    remoteBranchExists,
    lfsEnabled,
    lfsExtensions,
    lfsExactFiles,
  } = opts;

  // Escape path for PowerShell double-quoted string
  const safeTempFile = tempMsgFile.replace(/"/g, '`"').replace(/\\/g, '\\\\');

  const lines: string[] = [
    '$ErrorActionPreference = "Continue"',  // Don't throw on git stderr (git uses stderr for progress)
    '$ProgressPreference = "SilentlyContinue"',  // Suppress PS progress bars
    '',
    '# ── Color helpers ───────────────────────────────────────────────────────',
    'function Info($msg)    { Write-Host "[PushIt] >> $msg" -ForegroundColor Cyan }',
    'function Success($msg) { Write-Host "[PushIt] OK $msg" -ForegroundColor Green }',
    'function Warn($msg)    { Write-Host "[PushIt] !! $msg" -ForegroundColor Yellow }',
    'function Err($msg)     { Write-Host "[PushIt] ERR $msg" -ForegroundColor Red }',
    '',
    '# ── Error handler ───────────────────────────────────────────────────────',
    'function Handle-Error($output, $exitCode) {',
    '  if ($output -match "Authentication failed|Permission denied|could not read Username") {',
    '    Err "Authentication failed. Check your GitHub credentials."',
    '    Err "→ Run: git config --global credential.helper manager"',
    '    Err "→ Or see: https://docs.github.com/authentication"',
    `  } elseif ($output -match "Repository not found|does not exist") {`,
    '    Err "Repository not found. Check the URL and your access permissions."',
    `  } elseif ($output -match "non-fast-forward|Updates were rejected") {`,
    '    Err "Push rejected: remote has changes. Run: git pull origin ' + branchName + ' --rebase"',
    '  } else {',
    '    Err "Git operation failed (exit code: $exitCode)"',
    '    if ($output) { Err "Details: $output" }',
    '  }',
    '  exit $exitCode',
    '}',
    '',
    '# ── Cleanup ─────────────────────────────────────────────────────────────',
    `$tempFile = "${safeTempFile}"`,
    'try {',
    '',
  ];

  const indent = '  ';

  if (!isGitRepo) {
    lines.push(`${indent}Info "Initializing Git repository..."`);
    lines.push(`${indent}git init`);
    lines.push(`${indent}Success "Git initialized."`);
    lines.push('');
  }

  if (!hasRemote && repoUrl) {
    lines.push(`${indent}Info "Adding remote origin..."`);
    lines.push(`${indent}git remote add origin "${repoUrl}"`);
    lines.push(`${indent}Success "Remote origin added."`);
    lines.push('');
  }

  if (lfsEnabled) {
    lines.push(`${indent}Info "Setting up Git LFS..."`);
    lines.push(`${indent}git lfs install`);
    for (const ext of lfsExtensions) {
      lines.push(`${indent}git lfs track "${ext}"`);
      lines.push(`${indent}Success "LFS tracking: ${ext}"`);
    }
    for (const file of lfsExactFiles) {
      lines.push(`${indent}git lfs track "${file}"`);
      lines.push(`${indent}Success "LFS tracking: ${file}"`);
    }
    lines.push(`${indent}git add .gitattributes`);
    lines.push('');
  }

  lines.push(`${indent}Info "Switching to branch '${branchName}'..."`);
  lines.push(`${indent}git checkout -B "${branchName}"`);
  lines.push('');

  if (remoteBranchExists) {
    lines.push(`${indent}Info "Pulling remote changes from '${branchName}'..."`);
    lines.push(`${indent}$pullOut = (git pull origin "${branchName}" 2>&1) | Out-String`);
    lines.push(`${indent}$pullExit = $LASTEXITCODE`);
    lines.push(`${indent}if ($pullExit -eq 0) {`);
    lines.push(`${indent}  Success "Pull successful."`);
    lines.push(`${indent}} elseif ($pullOut -match "refusing to merge unrelated histories") {`);
    lines.push(`${indent}  Warn "Unrelated histories detected. Merging safely..."`);
    lines.push(`${indent}  $mergeOut = (git pull origin "${branchName}" --allow-unrelated-histories --no-edit 2>&1) | Out-String`);
    lines.push(`${indent}  if ($LASTEXITCODE -ne 0) {`);
    lines.push(`${indent}    Err "Merge conflict. Please resolve manually and re-run PushIt."`);
    lines.push(`${indent}    exit 1`);
    lines.push(`${indent}  }`);
    lines.push(`${indent}  Success "Remote histories merged."`);
    lines.push(`${indent}} else {`);
    lines.push(`${indent}  Handle-Error $pullOut $pullExit`);
    lines.push(`${indent}}`);
    lines.push('');
  } else {
    lines.push(`${indent}Info "New remote branch — skipping pull."`);
    lines.push('');
  }

  lines.push(`${indent}Info "Staging files: ${filesToPush}"`);
  lines.push(`${indent}git add -- ${filesToPush}`);
  lines.push('');

  lines.push(`${indent}Info "Committing..."`);
  lines.push(`${indent}$commitOut = (git commit -F "$tempFile" 2>&1) | Out-String`);
  lines.push(`${indent}$commitExit = $LASTEXITCODE`);
  lines.push(`${indent}if ($commitExit -ne 0) {`);
  lines.push(`${indent}  if ($commitOut -match "nothing to commit") {`);
  lines.push(`${indent}    Warn "Nothing new to commit. Pushing existing commits..."`);
  lines.push(`${indent}  } else {`);
  lines.push(`${indent}    Handle-Error $commitOut $commitExit`);
  lines.push(`${indent}  }`);
  lines.push(`${indent}}`);
  lines.push('');

  const pushFlags = remoteBranchExists ? '' : '-u ';
  lines.push(`${indent}Info "Pushing to GitHub (branch: ${branchName})..."`);
  lines.push(`${indent}$pushOut = (git push ${pushFlags}origin "${branchName}" 2>&1) | Out-String`);
  lines.push(`${indent}$pushExit = $LASTEXITCODE`);
  lines.push(`${indent}if ($pushExit -ne 0) { Handle-Error $pushOut $pushExit }`);
  lines.push('');
  lines.push(`${indent}Success "Successfully pushed to '${branchName}'!"`);
  lines.push('');
  lines.push('} finally {');
  lines.push('  # Always clean up temp commit message file');
  lines.push('  if (Test-Path $tempFile) { Remove-Item $tempFile -Force -ErrorAction SilentlyContinue }');
  lines.push('}');

  return lines.join('\n');
}