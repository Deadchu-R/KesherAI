import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readSessionTouched, writeSessionTouched } from "./worktree.js";

/**
 * A file-level checkpoint scoped to one session. Only files this session
 * touched are recorded, so reverting never clobbers another concurrent
 * session's work in the same repository.
 */
export interface SessionCheckpoint {
  /** Checkpoint identifier (matches the UI event id). */
  id: string;
  /** ISO timestamp when the checkpoint was taken. */
  createdAt: string;
  /** Files this session touched up to this checkpoint (relative paths). */
  touchedFiles: string[];
  /** Per-file snapshot: relative path → content before the next edit. */
  snapshots: Record<string, string | null>;
}

/**
 * Builds a session-scoped checkpoint from the current change list. Only files
 * the session actually touched are included; other sessions' files are ignored
 * even if they exist in the same worktree.
 *
 * @param worktreePath - Absolute path of the session's worktree.
 * @param id - Checkpoint identifier.
 * @param changes - All changes recorded in this session so far.
 * @returns The checkpoint to persist.
 */
export async function buildSessionCheckpoint(
  worktreePath: string,
  id: string,
  changes: readonly { path: string; before: string | null }[],
): Promise<SessionCheckpoint> {
  const touched = await readSessionTouched(worktreePath);
  const allowed = new Set(touched.map((f) => f.replace(/\\/g, "/")));
  const snapshots: Record<string, string | null> = {};
  for (const change of changes) {
    const rel = change.path.replace(/\\/g, "/");
    if (allowed.size > 0 && !allowed.has(rel)) continue;
    if (!(rel in snapshots)) snapshots[rel] = change.before;
  }
  return {
    id,
    createdAt: new Date().toISOString(),
    touchedFiles: [...new Set(Object.keys(snapshots))],
    snapshots,
  };
}

/**
 * Persists a session checkpoint inside the worktree. The file lives next to
 * the touched-files manifest so cleanup removes both together.
 *
 * @param worktreePath - Absolute path of the session's worktree.
 * @param checkpoint - The checkpoint to save.
 */
export async function saveSessionCheckpoint(worktreePath: string, checkpoint: SessionCheckpoint): Promise<void> {
  const file = join(worktreePath, `.kesher-session-checkpoint-${checkpoint.id}.json`);
  await writeFile(file, JSON.stringify(checkpoint, null, 2), "utf8");
}

/**
 * Loads a session checkpoint from disk. Returns undefined when the file is
 * missing or unreadable (the caller treats it as "nothing to revert").
 *
 * @param worktreePath - Absolute path of the session's worktree.
 * @param id - Checkpoint identifier.
 */
export async function loadSessionCheckpoint(worktreePath: string, id: string): Promise<SessionCheckpoint | undefined> {
  const file = join(worktreePath, `.kesher-session-checkpoint-${id}.json`);
  try {
    const raw = await readFile(file, "utf8");
    const parsed = JSON.parse(raw) as SessionCheckpoint;
    if (!parsed || typeof parsed !== "object" || !Array.isArray(parsed.touchedFiles)) return undefined;
    return parsed;
  } catch {
    return undefined;
  }
}

/**
 * Updates the session's touched-files manifest after a new edit. Call this
 * right after `recordChange` so checkpoints always know their scope.
 *
 * @param worktreePath - Absolute path of the session's worktree.
 * @param relPath - Relative path of the file just edited.
 */
export async function recordSessionTouchedFile(worktreePath: string, relPath: string): Promise<void> {
  const existing = await readSessionTouched(worktreePath);
  const normalized = relPath.replace(/\\/g, "/");
  if (existing.includes(normalized)) return;
  await writeSessionTouched(worktreePath, [...existing, normalized]);
}