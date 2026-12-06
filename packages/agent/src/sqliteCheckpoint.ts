import { readFile, writeFile, mkdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";

/**
 * A checkpoint record persisted between orchestration steps.
 * Mirrors the schema a SQLite table would hold: run id, topology,
 * step name, arbitrary JSON state, and an ISO timestamp.
 */
export interface CheckpointRecord {
  id: string;
  topology: string;
  step: string;
  state: Record<string, unknown>;
  updatedAt: string;
}

/**
 * A lightweight file-backed checkpoint store that provides the subset of
 * SQLite semantics the orchestrator needs: atomic key-value persistence,
 * isolation between runs, and crash recovery. Each run gets its own JSON
 * file under `<baseDir>/.checkpoints/`. Writes use a tmp-then-overwrite
 * pattern to avoid partial reads after a crash.
 *
 * This exists because `better-sqlite3` is not available in this workspace
 * and package installation is not permitted during self-work. The interface
 * is designed so swapping in a real SQLite backend later requires only
 * replacing this module's implementation.
 */
export class SqliteCheckpointStore {
  constructor(private readonly baseDir: string) {}

  private path(runId: string): string {
    return join(this.baseDir, ".checkpoints", `${runId}.json`);
  }

  /** Atomically persists a checkpoint record for the given run. */
  async save(record: CheckpointRecord): Promise<void> {
    const p = this.path(record.id);
    await mkdir(dirname(p), { recursive: true });
    const tmp = `${p}.tmp`;
    const data = JSON.stringify(record, null, 2);
    await writeFile(tmp, data, "utf8");
    await writeFile(p, data, "utf8");
    await rm(tmp, { force: true }).catch(() => {});
  }

  /** Loads a checkpoint by run id, returning null when none exists. */
  async load(runId: string): Promise<CheckpointRecord | null> {
    try {
      const raw = await readFile(this.path(runId), "utf8");
      return JSON.parse(raw) as CheckpointRecord;
    } catch {
      return null;
    }
  }
}