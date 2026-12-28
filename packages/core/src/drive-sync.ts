import type { Conversation, Project } from "@kesher/shared";
import type { RemoteItem } from "./google.js";
import type { Library, LibraryKind } from "./library.js";

/** A cloud folder the library can be kept in step with (Google Drive, OneDrive). */
export interface CloudStore {
  /** Whether the user is signed in. */
  readonly connected: boolean;
  list(): Promise<RemoteItem[]>;
  download(fileId: string): Promise<unknown>;
  upload(kind: LibraryKind, id: string, value: { updatedAt: string }): Promise<void>;
  remove(kind: LibraryKind, id: string): Promise<void>;
}

/** Where the last sync's time and error are shown (a config section). */
export interface SyncStatus {
  lastSync?: string;
  lastError?: string;
  /** Items deleted here that the cloud may still hold (`kind/id`): tried again on every pass until it lets them go. */
  pendingDeletes?: string[];
}

/** Compares at whole seconds: some clouds keep file times without milliseconds. */
const sec = (iso: string) => Math.floor(Date.parse(iso) / 1000);

/** Result of a full sync. */
export interface SyncResult {
  downloaded: number;
  uploaded: number;
}

/**
 * Keeps the library and the KesherAI folder in a cloud (Google Drive, OneDrive) in step:
 * every local save is uploaded a moment later, and {@link syncNow} brings
 * both sides up to date (the newer `updatedAt` wins).
 */
export class DriveSync {
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private running?: Promise<SyncResult>;
  /** While a pass runs: what it must not download (deleted here before or during it). */
  private skip?: Set<string>;

  /**
   * @param drive - The cloud (Google Drive or OneDrive).
   * @param library - The local library.
   * @param config - The cloud's config section (for the status shown in Settings).
   * @param save - Persists the config.
   */
  constructor(
    private readonly drive: CloudStore,
    private readonly library: Library,
    private readonly config: SyncStatus,
    private readonly save: () => Promise<void>,
  ) {
    library.onChange(({ kind, id, deleted }) => {
      const key = `${kind}/${id}`;
      if (deleted && this.drive.connected) {
        this.skip?.add(key);
        // Kept (and saved) before the push, so neither a failure nor closing the app loses the delete.
        if (this.owe(key, true)) void this.save().catch(() => undefined);
      } else if (!deleted && this.owe(key, false)) void this.save().catch(() => undefined);
      if (!this.drive.connected) return;
      clearTimeout(this.timers.get(key));
      this.timers.set(
        key,
        setTimeout(() => {
          this.timers.delete(key);
          void this.pushOne(kind, id, deleted);
        }, 2000),
      );
    });
  }

  /** Adds or drops a delete the cloud still owes; whether the list changed. */
  private owe(key: string, on: boolean): boolean {
    const keys = new Set(this.config.pendingDeletes);
    if (keys.has(key) === on) return false;
    if (on) keys.add(key);
    else keys.delete(key);
    if (keys.size) this.config.pendingDeletes = [...keys];
    else delete this.config.pendingDeletes;
    return true;
  }

  private async record(error?: unknown): Promise<void> {
    if (error) this.config.lastError = error instanceof Error ? error.message : String(error);
    else {
      delete this.config.lastError;
      this.config.lastSync = new Date().toISOString();
    }
    await this.save();
  }

  private async pushOne(kind: LibraryKind, id: string, deleted: boolean): Promise<void> {
    try {
      if (deleted) {
        await this.drive.remove(kind, id);
        this.owe(`${kind}/${id}`, false);
      } else {
        const value = await this.library.read(kind, id);
        if (value) await this.drive.upload(kind, id, value);
      }
      await this.record();
    } catch (err) {
      await this.record(err);
    }
  }

  /**
   * Downloads what is newer in Drive and uploads what is newer here.
   *
   * @returns How many items moved each way.
   */
  syncNow(): Promise<SyncResult> {
    this.running ??= (async () => {
      const skip = (this.skip = new Set(this.config.pendingDeletes));
      try {
        const remote = await this.drive.list();
        // Deletes that have not reached the cloud yet, before anything is downloaded.
        let owed: unknown;
        for (const key of this.config.pendingDeletes ?? []) {
          const there = remote.find((r) => `${r.kind}/${r.id}` === key);
          try {
            if (there) await this.drive.remove(there.kind, there.id);
            this.owe(key, false);
          } catch (err) {
            owed = err;
          }
        }
        const local = new Map(this.library.items().map((i) => [`${i.kind}/${i.id}`, i]));
        let downloaded = 0;
        let uploaded = 0;
        for (const r of remote) {
          const key = `${r.kind}/${r.id}`;
          const l = local.get(key);
          if (!skip.has(key) && (!l || sec(l.updatedAt) < sec(r.updatedAt))) {
            const value = (await this.drive.download(r.fileId)) as Project | Conversation;
            // Deleted while it was on its way.
            if (skip.has(key)) continue;
            await this.library.applyRemote(r.kind, value);
            downloaded++;
          }
        }
        const remoteKeys = new Map(remote.map((r) => [`${r.kind}/${r.id}`, r.updatedAt]));
        for (const [key, l] of local) {
          const r = remoteKeys.get(key);
          if (!r || sec(r) < sec(l.updatedAt)) {
            const value = await this.library.read(l.kind, l.id);
            if (value) {
              await this.drive.upload(l.kind, l.id, value);
              uploaded++;
            }
          }
        }
        await this.record(owed);
        return { downloaded, uploaded };
      } catch (err) {
        await this.record(err);
        throw err;
      } finally {
        this.running = undefined;
        this.skip = undefined;
      }
    })();
    return this.running;
  }
}
