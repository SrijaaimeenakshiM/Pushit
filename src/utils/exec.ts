import { exec } from 'child_process';
import { promisify } from 'util';

const execPromise = promisify(exec);

export interface ExecResult {
  stdout: string;
  stderr: string;
}

/**
 * Cross-platform async exec with timeout support.
 * Never blocks the VS Code extension host thread.
 */
export async function execAsync(
  command: string,
  options: {
    cwd?: string;
    timeout?: number;
    env?: NodeJS.ProcessEnv;
  } = {}
): Promise<ExecResult> {
  const { cwd, timeout = 30000, env } = options;
  const result = await execPromise(command, {
    cwd,
    timeout,
    env: env ?? process.env,
    // Increase buffer for large git outputs (e.g. ls-remote on big repos)
    maxBuffer: 10 * 1024 * 1024,
  });
  return {
    stdout: result.stdout.trim(),
    stderr: result.stderr.trim(),
  };
}

/**
 * Exec that returns null on failure instead of throwing.
 * Use for optional checks (e.g. "is this a git repo?").
 */
export async function execSafe(
  command: string,
  options: { cwd?: string; timeout?: number } = {}
): Promise<ExecResult | null> {
  try {
    return await execAsync(command, options);
  } catch {
    return null;
  }
}