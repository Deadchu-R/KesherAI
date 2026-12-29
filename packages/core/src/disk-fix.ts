/**
 * PC Health's disk manager, part 3: doing the fixes, safely.
 *
 * Rules of this file:
 * - A request carries only ids (a recommendation's id) or, for something the person picked while browsing, a path.
 *   Both go through {@link guardPath} (the never-delete list) here, again, just before anything is touched.
 * - `safe` places are deleted for good (they come back by themselves); everything else needs `confirm` and is moved
 *   to quarantine (`.kesher_trash` on the same drive, kept 7 days; on a mounted volume outside Windows the same-volume `.kesher_trash` at the volume's root) so it can be undone with {@link undoDiskFix}.
 * - What needs administrator rights (Windows\Temp and a few more) is done by ONE elevated helper (one Windows prompt).
 *   Its script is built only from {@link ELEVATED_TARGETS} by id, never from a path in the request.
 * - Every action is written to the ledger (`disk-fix-log.jsonl`): what, how much, how, and whether it can be undone.
 * - WSL / Docker / virtual disks are never removed (the guard says no); `advice` places only explain.
 */
import { execFile } from "node:child_process";
import { appendFile, lstat, mkdir, readdir, readFile, rename, rm } from "node:fs/promises";
import { basename, dirname, join, posix, win32 } from "node:path";
import type { CleanReport } from "./clean-progress.js";
import { bytesOf, deleteTree } from "./disk-walk.js";
import { ELEVATED_TARGETS, GUARD_TEXT, guardPath, normPath, QUARANTINE_DIR, within, type DiskEnv, type DiskRec } from "./disk-rules.js";

/** How long a quarantined item is kept for undo. */
export const TRASH_KEEP_MS = 7 * 86_400_000;

/** Where fixes run from: the data folder (ledger), the machine's places and the things tests replace. */
export interface FixDeps {
  /** KesherAI's data folder (the ledger lives here; elsewhere than Windows the quarantine too). */
  dataRoot: string;
  e: DiskEnv;
  now?: () => number;
  /** Runs the administrator helper for these target ids and waits for it. */
  elevated?: (ids: string[]) => Promise<void>;
  /** Empties the Recycle Bin. */
  emptyRecycle?: () => Promise<void>;
  /** Told what happens as it happens (clean-progress.ts); changes nothing of what is deleted. */
  report?: CleanReport;
  /** When the complete index the recommendations' sizes come from was made (ms); absent: every size is measured. */
  indexAt?: number;
}

/** One line of the ledger. */
export interface LedgerEntry {
  id: string;
  at: number;
  path: string;
  rule: string;
  /** Bytes freed (or moved aside, for quarantine). */
  bytes: number;
  mode: "deleted" | "cleaned" | "quarantined" | "recycle-emptied" | "system-task" | "vhdx-compact" | "hardlinked";
  /** Where a quarantined item is now. */
  trash?: string;
  by: "person" | "auto";
  /** Later events on the same id. */
  state?: "undone" | "purged";
}

const ledgerFile = (root: string) => join(root, "disk-fix-log.jsonl");

/** The ledger, newest first, with undone and purged items marked. */
export async function readLedger(dataRoot: string, limit = 100): Promise<LedgerEntry[]> {
  const text = await readFile(ledgerFile(dataRoot), "utf8").catch(() => "");
  const byId = new Map<string, LedgerEntry>();
  const order: string[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    try {
      const x = JSON.parse(line) as LedgerEntry & { event?: "undone" | "purged" };
      if (x.event) {
        const prev = byId.get(x.id);
        if (prev) prev.state = x.event;
      } else {
        byId.set(x.id, x);
        order.push(x.id);
      }
    } catch {
      /* a damaged line is skipped */
    }
  }
  return order.reverse().slice(0, limit).map((id) => byId.get(id)!);
}

/** The ids this process has given. */
const issued = new Set<string>();

/**
 * A ledger id: the recommendation id plus the time, so fixing the same place twice gives two records, also within one
 * millisecond (the reader keeps one record per id).
 */
function lid(id: string, at: number): string {
  let out = `${id}@${at}`;
  for (let n = 2; issued.has(out); n++) out = `${id}@${at}.${n}`;
  issued.add(out);
  return out;
}

/** Writes one line to the ledger (also used by the Windows tasks and the virtual disk steps). */
export const note = (root: string, line: object) => appendFile(ledgerFile(root), JSON.stringify(line) + "\n", "utf8");

export { bytesOf };

/** Deletes everything inside a folder and keeps the folder; what is in use is left. @returns Bytes really deleted. */
async function emptyFolder(dir: string, report?: CleanReport): Promise<number> {
  const names = await readdir(dir).catch(() => [] as string[]);
  const freed = await Promise.all(
    names.map(async (name) => {
      const p = join(dir, name);
      const r = await deleteTree(p);
      report?.at(p);
      if (r.error) report?.kept("in-use");
      else report?.removed(r.bytes);
      return r.bytes;
    }),
  );
  return freed.reduce((sum, n) => sum + n, 0);
}

/**
 * The size of what is about to be moved aside: the index's, when the index saw this folder and nothing was added to or
 * removed from it since (an estimate: what is freed is counted again when it is really deleted); else measured.
 */
async function movedBytes(rec: DiskRec, st: { mtimeMs: number; isDirectory(): boolean }, indexAt: number | undefined): Promise<number> {
  const known = indexAt !== undefined && st.isDirectory() && rec.bytes > 0 && st.mtimeMs < indexAt;
  return known ? rec.bytes : bytesOf(rec.path);
}

/**
 * The mounted volume a path is on, outside Windows: `/Volumes/<name>` (macOS), `/media/<user>/<name>`,
 * `/run/media/<user>/<name>` or `/mnt/<name>` (Linux), the same places the drive list scans (disk-drives.ts).
 *
 * @param path - A path to a file or folder.
 * @param e - The machine's places (the user name comes from the home folder; the macOS boot volume is not a mount here).
 * @returns The volume's root, or `undefined` when the path is on the system drive (or is the volume root itself).
 */
export function mountedVolumeRoot(path: string, e: Pick<DiskEnv, "plat" | "home">): string | undefined {
  if (e.plat === "win32") return undefined;
  const user = posix.basename(e.home);
  const parents = e.plat === "darwin" ? ["/Volumes"] : [`/media/${user}`, `/run/media/${user}`, "/mnt"];
  const p = posix.normalize(path);
  for (const parent of parents) {
    if (!p.startsWith(`${parent}/`)) continue;
    const [name, ...rest] = p.slice(parent.length + 1).split("/").filter(Boolean);
    if (!name || !rest.length || name.startsWith(".") || (e.plat === "darwin" && name === "Macintosh HD")) continue;
    return posix.join(parent, name);
  }
  return undefined;
}

/**
 * The quarantine folder for a path: `.kesher_trash` on the same volume, so moving is an instant rename (a move across
 * volumes would copy the whole item, or fail). Windows: the drive root. macOS / Linux: the root of the mounted volume the
 * path is on ({@link mountedVolumeRoot}); anything else is on the system drive, where the data folder is.
 */
export function trashRoot(path: string, d: Pick<FixDeps, "dataRoot" | "e">): string {
  if (d.e.plat === "win32") return join(win32.parse(path).root, QUARANTINE_DIR);
  const vol = mountedVolumeRoot(path, d.e);
  return vol ? posix.join(vol, QUARANTINE_DIR) : join(d.dataRoot, "disk-trash");
}

/** What came of a fix call. */
export interface FixResult {
  done: Array<{ id: string; mode: LedgerEntry["mode"]; bytes: number }>;
  failed: Array<{ id: string; error: string }>;
  freed: number;
}

/**
 * Does the chosen fixes.
 *
 * @param recs - The recommendations (or `custom` ones for a browsed path), already looked up by the server from ids.
 * @param confirm - The person confirmed (needed for anything not `safe`).
 * @param d - Where and with what.
 * @param by - Who asked.
 */
export async function runDiskFixes(recs: DiskRec[], confirm: boolean, d: FixDeps, by: "person" | "auto" = "person"): Promise<FixResult> {
  const now = d.now ?? Date.now;
  const out: FixResult = { done: [], failed: [], freed: 0 };
  const elevatedIds: Array<{ rec: DiskRec; before: number }> = [];
  for (const rec of recs.slice(0, 50)) {
    try {
      d.report?.place(rec.id);
      d.report?.at(rec.path);
      const g = guardPath(rec.path, d.e);
      if (rec.risk === "never" || rec.action === "advice") throw new Error("Not removed by KesherAI: " + (g.ok ? "explained only" : GUARD_TEXT[g.reason].en));
      if (rec.action !== "empty-recycle" && !g.ok) throw new Error("Protected: " + GUARD_TEXT[g.reason].en);
      if (rec.risk !== "safe" && !confirm) throw new Error("Needs the person's confirmation.");
      if (rec.action === "empty-recycle") {
        if (!d.emptyRecycle) throw new Error("Not available here.");
        const before = rec.bytes;
        await d.emptyRecycle();
        await note(d.dataRoot, { id: lid(rec.id, now()), at: now(), path: rec.path, rule: rec.ruleId, bytes: before, mode: "recycle-emptied", by });
        out.done.push({ id: rec.id, mode: "recycle-emptied", bytes: before });
        out.freed += before;
        d.report?.removed(before);
        continue;
      }
      const st = await lstat(rec.path).catch(() => undefined);
      if (!st) throw new Error("It is already gone.");
      if (st.isSymbolicLink()) throw new Error("A link: not followed.");
      if (rec.admin) {
        // Done in one go below by the elevated helper, only for ids it knows.
        if (!ELEVATED_TARGETS.some((t) => t.id === rec.ruleId)) throw new Error("Not a known system place.");
        elevatedIds.push({ rec, before: await bytesOf(rec.path) });
        continue;
      }
      if (rec.risk === "safe") {
        // One pass: each file is counted as it goes, so only what is really gone is called freed.
        let bytes: number;
        if (rec.action === "clean") bytes = await emptyFolder(rec.path, d.report);
        else {
          const r = await deleteTree(rec.path);
          if (r.error) throw r.error;
          bytes = r.bytes;
        }
        const mode = rec.action === "clean" ? "cleaned" : "deleted";
        await note(d.dataRoot, { id: lid(rec.id, now()), at: now(), path: rec.path, rule: rec.ruleId, bytes, mode, by });
        out.done.push({ id: rec.id, mode, bytes });
        out.freed += bytes;
        if (rec.action === "delete") d.report?.removed(bytes);
        d.report?.settle(rec.id, bytes);
      } else {
        const bytes = await movedBytes(rec, st, d.indexAt);
        const dest = join(trashRoot(rec.path, d), `${now()}-${Math.random().toString(36).slice(2, 8)}`, basename(rec.path));
        await mkdir(dirname(dest), { recursive: true });
        await rename(rec.path, dest);
        await note(d.dataRoot, { id: lid(rec.id, now()), at: now(), path: rec.path, rule: rec.ruleId, bytes, mode: "quarantined", trash: dest, by });
        out.done.push({ id: rec.id, mode: "quarantined", bytes });
        d.report?.removed(bytes, true);
        // Moved aside, not freed yet: freed is counted when it is purged (or the person chooses "free now").
      }
    } catch (err) {
      const why = (err as Error).message;
      d.report?.kept(/^(Protected|Not removed|Needs the person|Not a known|A link)/.test(why) ? "refused" : "failed", why);
      out.failed.push({ id: rec.id, error: why });
    }
  }
  if (elevatedIds.length) {
    try {
      if (!d.elevated) throw new Error("The administrator helper is not available here.");
      for (const { rec } of elevatedIds) {
        d.report?.place(rec.id);
        d.report?.at(rec.path);
      }
      await d.elevated([...new Set(elevatedIds.map((x) => x.rec.ruleId))]);
      for (const { rec, before } of elevatedIds) {
        const bytes = Math.max(0, before - (await bytesOf(rec.path)));
        const mode = rec.action === "clean" ? "cleaned" : "deleted";
        await note(d.dataRoot, { id: lid(rec.id, now()), at: now(), path: rec.path, rule: rec.ruleId, bytes, mode, by });
        out.done.push({ id: rec.id, mode, bytes });
        out.freed += bytes;
        d.report?.settle(rec.id, bytes);
      }
    } catch (err) {
      for (const { rec } of elevatedIds) {
        d.report?.place(rec.id);
        d.report?.kept("failed", (err as Error).message);
        out.failed.push({ id: rec.id, error: (err as Error).message });
      }
    }
  }
  return out;
}

/**
 * Puts a quarantined item back where it was.
 *
 * @param id - The ledger id.
 * @param d - Where and with what.
 */
export async function undoDiskFix(id: string, d: Pick<FixDeps, "dataRoot" | "e" | "now">): Promise<{ ok: true; path: string } | { ok: false; error: string }> {
  const item = (await readLedger(d.dataRoot, 5000)).find((x) => x.id === id && x.mode === "quarantined" && !x.state);
  if (!item?.trash) return { ok: false, error: "Nothing to undo for that." };
  // The trash path must be inside the quarantine folder (the ledger is a file; do not trust it blindly).
  const root = normPath(trashRoot(item.path, d), d.e);
  if (!within(normPath(item.trash, d.e), root, d.e) || !guardPath(item.path, d.e).ok) return { ok: false, error: "Refused: the record does not match the quarantine." };
  if (await lstat(item.path).then(() => true, () => false)) return { ok: false, error: "Something is already there; not overwritten." };
  try {
    await mkdir(dirname(item.path), { recursive: true });
    await rename(item.trash, item.path);
    await rm(dirname(item.trash), { recursive: true, force: true });
    await note(d.dataRoot, { id, at: (d.now ?? Date.now)(), event: "undone" });
    return { ok: true, path: item.path };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * Deletes quarantined items older than {@link TRASH_KEEP_MS} (or all of them with `all`), and counts what that freed.
 * An item that could not be deleted whole stays in the ledger for the next time.
 *
 * @returns Bytes freed.
 */
export async function purgeTrash(d: Pick<FixDeps, "dataRoot" | "e" | "now">, all = false): Promise<number> {
  const now = (d.now ?? Date.now)();
  let freed = 0;
  for (const item of await readLedger(d.dataRoot, 5000)) {
    if (item.mode !== "quarantined" || item.state || !item.trash) continue;
    if (!all && now - item.at < TRASH_KEEP_MS) continue;
    if (!within(normPath(item.trash, d.e), normPath(trashRoot(item.path, d), d.e), d.e)) continue;
    const r = await deleteTree(dirname(item.trash));
    freed += r.bytes;
    if (!r.error) await note(d.dataRoot, { id: item.id, at: now, event: "purged" });
  }
  return freed;
}

/**
 * The PowerShell script for the administrator helper: for each known target id, empty the folder (or remove the file).
 * Built only from {@link ELEVATED_TARGETS}; an unknown id is dropped. Paths are written in single quotes.
 */
export function elevatedScript(ids: string[], e: DiskEnv): string {
  const lines = ["$ErrorActionPreference='SilentlyContinue'"];
  for (const id of ids) {
    const t = ELEVATED_TARGETS.find((x) => x.id === id);
    if (!t) continue;
    const p = t.path(e).replace(/'/g, "''");
    lines.push(t.kind === "contents" ? `Get-ChildItem -LiteralPath '${p}' -Force | Remove-Item -Recurse -Force` : `Remove-Item -LiteralPath '${p}' -Force`);
  }
  return lines.join("\n");
}

/**
 * Runs a PowerShell script elevated: PowerShell asks Windows for rights (the one prompt), runs it and ends. The script
 * goes in as an encoded command (no file another program could change in between). Callers pass only constant or
 * list-built text (see {@link elevatedScript}, disk-win-tasks.ts, disk-vhdx.ts), never text from a request.
 */
export function runElevatedScript(script: string, e: DiskEnv, timeoutMs = 10 * 60_000): Promise<void> {
  if (e.plat !== "win32" || !script.trim()) return Promise.reject(new Error("The administrator helper runs on Windows only."));
  const encoded = Buffer.from(script, "utf16le").toString("base64");
  const outer = `$p = Start-Process -FilePath powershell.exe -Verb RunAs -Wait -PassThru -WindowStyle Hidden -ArgumentList '-NoProfile','-NonInteractive','-EncodedCommand','${encoded}'; exit $p.ExitCode`;
  return new Promise((done, fail) =>
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", outer], { windowsHide: true, timeout: timeoutMs }, (err) => (err ? fail(new Error("Windows did not give administrator rights (or it was refused, or the tool failed).")) : done())),
  );
}

/** Runs the administrator helper for the clean-up targets (one Windows prompt); see {@link elevatedScript}. */
export function runElevated(ids: string[], e: DiskEnv): Promise<void> {
  const script = elevatedScript(ids, e);
  if (script.split("\n").length < 2) return Promise.reject(new Error("The administrator helper runs on Windows only."));
  return runElevatedScript(script, e);
}

/** Empties the current user's Recycle Bin (no administrator rights needed). */
export function emptyRecycleBin(): Promise<void> {
  return new Promise((done, fail) =>
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Clear-RecycleBin -Force -ErrorAction SilentlyContinue"], { windowsHide: true, timeout: 120_000 }, (err) => (err ? fail(err) : done())),
  );
}
