import fs from 'node:fs';
import path from 'node:path';
import { resolveWorkspacePath } from './security.ts';
import type { BranchState, WorkspaceFileEntry } from './types.ts';

export interface BranchOverlayDelta {
  written: Record<string, string>;
  deleted: string[];
}

export function sanitizeBranchId(rawBranchId: string): string {
  const cleaned = String(rawBranchId ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64);
  if (!cleaned) {
    throw new Error(`ERR_INVALID_BRANCH_ID: Branch ID "${rawBranchId}" is invalid.`);
  }
  return cleaned;
}

/**
 * Resolves the isolated Copy-on-Write overlay directory for a speculative branch:
 * `<tenantDataDir>/branches/<branchId>/overlay/`
 */
export function getBranchOverlayDir(tenantDataDir: string, branchId: string): string {
  const safeId = sanitizeBranchId(branchId);
  const branchesBase = path.resolve(tenantDataDir, 'branches');
  const branchDir = path.resolve(branchesBase, safeId);
  if (branchDir === branchesBase || !branchDir.startsWith(branchesBase + path.sep)) {
    throw new Error(`ERR_INVALID_BRANCH_ID: Branch "${branchId}" escapes branches directory.`);
  }
  return path.join(branchDir, 'overlay');
}

/**
 * Reads a file from the branch's Copy-on-Write virtual view:
 * 1. Returns `null` if the normalized path is in `branch.tombstones`.
 * 2. Returns the branch overlay file bytes if present on disk.
 * 3. Falls back to `baseSnapshotFiles[normalizedRelPath]`, or `null` if absent.
 */
export function readBranchFile(
  workspaceRoot: string,
  tenantDataDir: string,
  branch: BranchState,
  baseSnapshotFiles: Record<string, string>,
  relPath: string,
): string | null {
  const { normalizedRelPath } = resolveWorkspacePath(workspaceRoot, relPath);
  if (branch.tombstones.includes(normalizedRelPath)) {
    return null;
  }

  const overlayDir = getBranchOverlayDir(tenantDataDir, branch.branchId);
  const { absolutePath: overlayFilePath } = resolveWorkspacePath(overlayDir, normalizedRelPath);
  if (fs.existsSync(overlayFilePath) && fs.statSync(overlayFilePath).isFile()) {
    return fs.readFileSync(overlayFilePath, 'utf8');
  }

  if (Object.prototype.hasOwnProperty.call(baseSnapshotFiles, normalizedRelPath)) {
    return baseSnapshotFiles[normalizedRelPath];
  }

  return null;
}

/**
 * Writes a file exclusively into the branch's Copy-on-Write overlay directory without
 * touching live `workspaceRoot`. Clears any prior tombstone for that path.
 */
export function writeBranchFile(
  workspaceRoot: string,
  tenantDataDir: string,
  branch: BranchState,
  relPath: string,
  content: string,
): { path: string; sizeBytes: number; written: boolean } {
  const { normalizedRelPath } = resolveWorkspacePath(workspaceRoot, relPath);
  const overlayDir = getBranchOverlayDir(tenantDataDir, branch.branchId);
  const { absolutePath: overlayFilePath } = resolveWorkspacePath(overlayDir, normalizedRelPath);

  fs.mkdirSync(path.dirname(overlayFilePath), { recursive: true });
  fs.writeFileSync(overlayFilePath, content, 'utf8');

  const tombIdx = branch.tombstones.indexOf(normalizedRelPath);
  if (tombIdx >= 0) {
    branch.tombstones.splice(tombIdx, 1);
  }
  branch.updatedAt = Date.now();

  return {
    path: normalizedRelPath,
    sizeBytes: Buffer.byteLength(content, 'utf8'),
    written: true,
  };
}

/**
 * Deletes a file inside the branch's Copy-on-Write view by removing any overlay file
 * and recording a tombstone so reads do not fall through to the base snapshot.
 */
export function deleteBranchFile(
  workspaceRoot: string,
  tenantDataDir: string,
  branch: BranchState,
  baseSnapshotFiles: Record<string, string>,
  relPath: string,
): { path: string; deleted: boolean } {
  const { normalizedRelPath } = resolveWorkspacePath(workspaceRoot, relPath);
  const currentContent = readBranchFile(
    workspaceRoot,
    tenantDataDir,
    branch,
    baseSnapshotFiles,
    normalizedRelPath,
  );
  if (currentContent === null) {
    throw new Error(
      `ERR_ENOENT: File "${normalizedRelPath}" does not exist in branch "${branch.branchId}".`,
    );
  }

  const overlayDir = getBranchOverlayDir(tenantDataDir, branch.branchId);
  const { absolutePath: overlayFilePath } = resolveWorkspacePath(overlayDir, normalizedRelPath);
  if (fs.existsSync(overlayFilePath)) {
    fs.unlinkSync(overlayFilePath);
  }

  if (!branch.tombstones.includes(normalizedRelPath)) {
    branch.tombstones.push(normalizedRelPath);
  }
  branch.updatedAt = Date.now();

  return {
    path: normalizedRelPath,
    deleted: true,
  };
}

function walkOverlayFiles(
  workspaceRoot: string,
  overlayDir: string,
): Array<{ relPath: string; content: string; sizeBytes: number; mtimeMs: number }> {
  if (!fs.existsSync(overlayDir)) return [];
  const results: Array<{ relPath: string; content: string; sizeBytes: number; mtimeMs: number }> =
    [];

  const walk = (dir: string) => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.name.startsWith('.git')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rawRel = path.relative(overlayDir, full).split(path.sep).join('/');
        const { normalizedRelPath } = resolveWorkspacePath(workspaceRoot, rawRel);
        const stat = fs.statSync(full);
        const content =
          stat.size <= 256 * 1024 ? fs.readFileSync(full, 'utf8') : '[Binary or large file]';
        results.push({
          relPath: normalizedRelPath,
          content,
          sizeBytes: stat.size,
          mtimeMs: stat.mtimeMs,
        });
      }
    }
  };

  walk(overlayDir);
  return results;
}

/**
 * Lists the full virtual workspace visible to `branch` by overlaying its CoW writes
 * and tombstones on top of `baseSnapshotFiles`.
 */
export function listBranchFiles(
  workspaceRoot: string,
  tenantDataDir: string,
  branch: BranchState,
  baseSnapshotFiles: Record<string, string>,
): WorkspaceFileEntry[] {
  const tombstoneSet = new Set(branch.tombstones);
  const merged = new Map<string, WorkspaceFileEntry>();

  for (const [rawPath, content] of Object.entries(baseSnapshotFiles)) {
    const { normalizedRelPath } = resolveWorkspacePath(workspaceRoot, rawPath);
    if (tombstoneSet.has(normalizedRelPath)) continue;
    merged.set(normalizedRelPath, {
      path: normalizedRelPath,
      sizeBytes: Buffer.byteLength(content, 'utf8'),
      updatedAt: branch.createdAt,
      content,
    });
  }

  const overlayDir = getBranchOverlayDir(tenantDataDir, branch.branchId);
  for (const entry of walkOverlayFiles(workspaceRoot, overlayDir)) {
    if (tombstoneSet.has(entry.relPath)) continue;
    merged.set(entry.relPath, {
      path: entry.relPath,
      sizeBytes: entry.sizeBytes,
      updatedAt: entry.mtimeMs,
      content: entry.content,
    });
  }

  return Array.from(merged.values()).sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * Returns ONLY the modified/added files and deleted tombstones recorded in a branch's
 * CoW overlay (lightweight delta map for merging and inspection).
 */
export function materializeBranchOverlay(
  workspaceRoot: string,
  tenantDataDir: string,
  branch: BranchState,
): BranchOverlayDelta {
  const tombstoneSet = new Set(branch.tombstones);
  const overlayDir = getBranchOverlayDir(tenantDataDir, branch.branchId);
  const written: Record<string, string> = {};

  for (const entry of walkOverlayFiles(workspaceRoot, overlayDir)) {
    if (!tombstoneSet.has(entry.relPath)) {
      written[entry.relPath] = entry.content;
    }
  }

  const deleted = branch.tombstones
    .map((p) => resolveWorkspacePath(workspaceRoot, p).normalizedRelPath)
    .filter((p) => !(p in written))
    .sort();

  return { written, deleted };
}

/**
 * Restores a single file inside a branch's CoW overlay during branch-scoped LIFO undo.
 */
export function restoreBranchFileOnUndo(
  workspaceRoot: string,
  tenantDataDir: string,
  branch: BranchState,
  relPath: string,
  existedBefore: boolean,
  previousContent: string | null,
  existedInBase: boolean,
): void {
  const { normalizedRelPath } = resolveWorkspacePath(workspaceRoot, relPath);
  const overlayDir = getBranchOverlayDir(tenantDataDir, branch.branchId);
  const { absolutePath: overlayFilePath } = resolveWorkspacePath(overlayDir, normalizedRelPath);

  if (existedBefore && typeof previousContent === 'string') {
    fs.mkdirSync(path.dirname(overlayFilePath), { recursive: true });
    fs.writeFileSync(overlayFilePath, previousContent, 'utf8');
    const idx = branch.tombstones.indexOf(normalizedRelPath);
    if (idx >= 0) branch.tombstones.splice(idx, 1);
  } else {
    if (fs.existsSync(overlayFilePath)) {
      fs.unlinkSync(overlayFilePath);
    }
    if (existedInBase) {
      if (!branch.tombstones.includes(normalizedRelPath)) {
        branch.tombstones.push(normalizedRelPath);
      }
    } else {
      const idx = branch.tombstones.indexOf(normalizedRelPath);
      if (idx >= 0) branch.tombstones.splice(idx, 1);
    }
  }
  branch.updatedAt = Date.now();
}

/**
 * Removes the on-disk overlay directory for a discarded or reset branch.
 */
export function removeBranchOverlayDir(tenantDataDir: string, branchId: string): void {
  const overlayDir = getBranchOverlayDir(tenantDataDir, branchId);
  const branchDir = path.dirname(overlayDir);
  if (fs.existsSync(branchDir)) {
    fs.rmSync(branchDir, { recursive: true, force: true });
  }
}
