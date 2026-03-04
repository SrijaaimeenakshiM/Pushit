import * as fs from 'fs';
import * as path from 'path';
import { isGitIgnored } from './repo';

export interface LargeFileInfo {
  extensions: Set<string>;       // e.g. Set(['*.mp4', '*.psd'])
  exactFiles: string[];          // files without extension, by name only (for lfs track)
  totalCount: number;
  totalSizeBytes: number;
}

// Directories to always skip during scan
const SKIP_DIRS = new Set(['.git', 'node_modules', '.vscode', 'dist', 'out', 'build', '.next', '__pycache__']);

/**
 * Recursively scan a directory for files exceeding the LFS threshold.
 * Skips gitignored files, node_modules, and .git internals.
 * All I/O is async — does not block the extension host.
 */
export async function scanForLargeFiles(
  workspacePath: string,
  threshold: number
): Promise<LargeFileInfo> {
  const extensions = new Set<string>();
  const exactFiles: string[] = [];
  let totalCount = 0;
  let totalSizeBytes = 0;

  async function walk(dir: string): Promise<void> {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return; // Permission denied or similar — skip silently
    }

    const tasks = entries.map(async (entry) => {
      const fullPath = path.join(dir, entry.name);

      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          await walk(fullPath);
        }
        return;
      }

      if (!entry.isFile()) {return;}

      let stats: fs.Stats;
      try {
        stats = await fs.promises.stat(fullPath);
      } catch {
        return;
      }

      if (stats.size <= threshold) {return;}

      // Check gitignore with timeout protection
      const ignored = await isGitIgnored(workspacePath, fullPath);
      if (ignored) {return;}

      totalCount++;
      totalSizeBytes += stats.size;

      const ext = path.extname(entry.name);
      if (ext) {
        extensions.add(`*${ext}`);
      } else {
        // Track by exact filename (not path) for LFS pattern matching
        exactFiles.push(entry.name);
      }
    });

    // Process entries concurrently within each directory
    await Promise.all(tasks);
  }

  await walk(workspacePath);
  return { extensions, exactFiles, totalCount, totalSizeBytes };
}

/**
 * Format bytes to a human-readable string.
 */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)}GB`;
  }
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
  }
  return `${(bytes / 1024).toFixed(1)}KB`;
}