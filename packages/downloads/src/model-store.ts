/**
 * Model files stored by their content: each checked file is kept once, as `<store>/sha256/<hash>`, and every place
 * that needs it (another repo's copy, the same file under another name, the heavy-data drive's folder on the same
 * drive) is a hard link to it. The same model downloaded twice then takes the disk once, and a file the store
 * already holds is not downloaded again at all: the new name is linked in a moment.
 *
 * Only files whose SHA-256 was checked go in (a hash the file was not checked against could put the wrong bytes under
 * a name). A hard link needs both names on one drive, so each drive has its own store (beside its models folder), and
 * when a link cannot be made (another drive, FAT32, a share) the file simply stays a plain file. The store's blobs
 * have no extension, so the model scanners (which look for `.gguf`, `.safetensors`…) never list them twice.
 */
import { link, mkdir, readdir, rename, stat, unlink } from "node:fs/promises";
import { dirname, join } from "node:path";

const HEX64 = /^[0-9a-f]{64}$/;

/** What {@link ModelStore.adopt} did with a file. */
export type AdoptResult =
  /** The store had the same content already: the file is now a link to it (its old copy's space is free). */
  | "linked"
  /** The file became the store's copy (a second name for the same bytes, no space used). */
  | "stored"
  /** Already the store's copy. */
  | "already"
  /** Left as a plain file: the link could not be made (another drive, a file system without hard links). */
  | "kept";

/**
 * One drive's content store.
 *
 * @example
 * ```ts
 * const store = new ModelStore("E:/KesherAI/models/.store");
 * if (await store.place(sha, dest)) return; // no download needed
 * // … download and check dest …
 * await store.adopt(dest, sha);
 * ```
 */
export class ModelStore {
  /** @param root - The store folder (on the same drive as the models it serves). */
  constructor(readonly root: string) {}

  /**
   * Where the copy of a hash lives.
   *
   * @param sha256 - Lower- or upper-case hex SHA-256.
   * @returns The blob's path.
   * @throws Error for anything that is not a 64-character hex hash (never a path from outside).
   */
  blobPath(sha256: string): string {
    const h = sha256.trim().toLowerCase();
    if (!HEX64.test(h)) throw new Error("Not a SHA-256 hash");
    return join(this.root, "sha256", h);
  }

  /**
   * Whether the store holds this content (with the expected size, when given).
   *
   * @param sha256 - The hash.
   * @param size - The file's size in bytes, when known: a blob of another size is not counted.
   */
  async has(sha256: string, size?: number): Promise<boolean> {
    const st = await stat(this.blobPath(sha256)).catch(() => undefined);
    return !!st?.isFile() && (size === undefined || st.size === size);
  }

  /**
   * Puts the stored content at `dest` as a hard link, when the store has it: a download that is then not needed.
   * An existing file at `dest` is replaced only by a whole link (made beside it, then renamed over it).
   *
   * @param sha256 - The content's hash.
   * @param dest - Where the file should be.
   * @param size - The expected size, when known.
   * @returns True when `dest` now holds the content; false when the store lacks it or the link failed.
   */
  async place(sha256: string, dest: string, size?: number): Promise<boolean> {
    if (!(await this.has(sha256, size))) return false;
    await mkdir(dirname(dest), { recursive: true });
    return this.linkOver(this.blobPath(sha256), dest);
  }

  /**
   * Takes a checked file into the store: it becomes the store's copy, or, when the store has the same content, a link
   * to that copy (the duplicate's space comes free).
   *
   * @param file - A file whose SHA-256 was checked.
   * @param sha256 - That hash.
   * @returns What was done.
   */
  async adopt(file: string, sha256: string): Promise<AdoptResult> {
    const blob = this.blobPath(sha256);
    const [f, b] = await Promise.all([stat(file), stat(blob).catch(() => undefined)]);
    if (b && b.ino === f.ino && b.dev === f.dev) return "already";
    if (b?.isFile() && b.size === f.size) return (await this.linkOver(blob, file)) ? "linked" : "kept";
    await mkdir(dirname(blob), { recursive: true });
    // A blob of the wrong size is damaged: it goes, and this file takes its place.
    if (b) await unlink(blob).catch(() => undefined);
    try {
      await link(file, blob);
      return "stored";
    } catch {
      return "kept";
    }
  }

  /**
   * Takes the stored copy out when `file` is that copy (the same bytes on disk): used when the file was found bad, so
   * no later download is linked to the bad bytes. Other names of the file keep it.
   *
   * @param file - The file found bad.
   * @param sha256 - The hash it should have had.
   * @returns True when the stored copy was removed.
   */
  async dropIfSame(file: string, sha256: string): Promise<boolean> {
    const blob = this.blobPath(sha256);
    const [f, b] = await Promise.all([stat(file).catch(() => undefined), stat(blob).catch(() => undefined)]);
    if (!f || !b || f.ino !== b.ino || f.dev !== b.dev) return false;
    return unlink(blob).then(() => true, () => false);
  }

  /**
   * Blobs no model uses any more: only the store's own name is left (link count 1), e.g. after a model was deleted.
   *
   * @returns Their paths and sizes.
   */
  async orphans(): Promise<Array<{ path: string; size: number }>> {
    const dir = join(this.root, "sha256");
    const names = await readdir(dir).catch(() => [] as string[]);
    const out: Array<{ path: string; size: number }> = [];
    for (const n of names) {
      if (!HEX64.test(n)) continue;
      const p = join(dir, n);
      const st = await stat(p).catch(() => undefined);
      if (st?.isFile() && st.nlink <= 1) out.push({ path: p, size: st.size });
    }
    return out;
  }

  /**
   * Removes the blobs no model uses, so deleting a model frees its space.
   *
   * @returns How many bytes came free.
   */
  async prune(): Promise<number> {
    let freed = 0;
    for (const o of await this.orphans()) if (await unlink(o.path).then(() => true, () => false)) freed += o.size;
    return freed;
  }

  /** Makes `to` a hard link of `from`, replacing a file there only once the link exists. */
  private async linkOver(from: string, to: string): Promise<boolean> {
    const tmp = `${to}.link-${process.pid}-${Date.now()}`;
    try {
      await link(from, tmp);
    } catch {
      return false;
    }
    try {
      await rename(tmp, to);
      return true;
    } catch {
      await unlink(tmp).catch(() => undefined);
      return false;
    }
  }
}
