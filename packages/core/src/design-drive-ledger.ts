/**
 * What the optional Google Drive copy of a design batch has already put in Drive (Roee's Drive follow-ups: resume a
 * half-uploaded batch, a Drive link per design). One small record per batch, kept on the PC next to the publish
 * settings: Drive folder ids, file ids, links and sizes only. No token, no local path (file names are relative to the
 * batch folder) and no file content. Pure logic and validation; the file read and write live in design-proposals.ts.
 */

/** A file that is in Drive. */
export interface LedgerFile {
  id: string;
  link: string;
  size: number;
}

/** One batch's Drive record. */
export interface DriveLedger {
  batchId: string;
  /** ISO time of the first try. */
  at: string;
  /** What the batch is made of: each design's folder name and its files (the same list the upload was given). */
  plan: Array<{ folder: string; files: string[] }>;
  /** The batch's folder in Drive, once made. */
  batchFolder?: string;
  /** Drive folder id by design folder name. */
  folders: Record<string, string>;
  /** Uploaded files by relative path (`index.json`, `<design folder>/<file>`). */
  files: Record<string, LedgerFile>;
  /** The last error by relative path, for files not up yet (cut to 200 characters). */
  errors: Record<string, string>;
}

/** What the card and the chat show of a batch's Drive copy. */
export interface DriveView {
  /** Files in Drive / files in the batch. */
  uploaded: number;
  total: number;
  /** Files still to go up, with the last reason when there is one. */
  pending: Array<{ file: string; error?: string }>;
  /** The batch's folder in Drive. */
  link?: string;
  /** Each design's folder in Drive and its board page. */
  designs: Array<{ folder: string; link: string; board?: string }>;
}

/** Most batches kept. */
export const LEDGER_KEEP = 10;
const MAX_FILES = 2000;
const ID = /^[\w.:-]{1,200}$/;
const DRIVE_LINK = /^https:\/\/drive\.google\.com\/[\w\-./?=&%]{1,300}$/;
const REL = /^[^\0]{1,300}$/;

/** The relative path of the batch index. */
export const INDEX_FILE = "index.json";

/**
 * A new record for a batch.
 *
 * @param batchId - The batch id.
 * @param at - ISO time.
 * @param plan - Each design's folder and files.
 */
export function newLedger(batchId: string, at: string, plan: ReadonlyArray<{ folder: string; files: readonly string[] }>): DriveLedger {
  return { batchId, at, plan: plan.map((p) => ({ folder: p.folder, files: [...p.files] })), folders: {}, files: {}, errors: {} };
}

/** The relative path of one design file. */
export function relPath(folder: string, file: string): string {
  return `${folder}/${file}`;
}

/** Every relative path the batch is made of: the index first, then each design's files. */
export function allPaths(l: DriveLedger): string[] {
  return [INDEX_FILE, ...l.plan.flatMap((p) => p.files.map((f) => relPath(p.folder, f)))];
}

/**
 * The files not in Drive yet, in upload order.
 *
 * @param l - The batch record.
 */
export function pendingPaths(l: DriveLedger): string[] {
  return allPaths(l).filter((p) => !l.files[p]);
}

/**
 * The words-free view for the card, the route and the chat tool.
 *
 * @param l - The batch record.
 */
export function ledgerView(l: DriveLedger): DriveView {
  const all = allPaths(l);
  const pending = pendingPaths(l).map((file) => (l.errors[file] ? { file, error: l.errors[file] } : { file }));
  const designs: DriveView["designs"] = [];
  for (const p of l.plan) {
    const id = l.folders[p.folder];
    if (!id) continue;
    const board = l.files[relPath(p.folder, "board.html")]?.link;
    designs.push({ folder: p.folder, link: `https://drive.google.com/drive/folders/${id}`, ...(board ? { board } : {}) });
  }
  return { uploaded: all.length - pending.length, total: all.length, pending, ...(l.batchFolder ? { link: `https://drive.google.com/drive/folders/${l.batchFolder}` } : {}), designs };
}

/**
 * Reads a record from disk with every field checked: a damaged or hand-edited file gives `undefined`, never a
 * throw, and links must be Drive links (so the card never links anywhere else).
 *
 * @param raw - Parsed JSON.
 */
export function cleanLedger(raw: unknown): DriveLedger | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.batchId !== "string" || !ID.test(r.batchId) || typeof r.at !== "string" || !Array.isArray(r.plan)) return undefined;
  const plan: DriveLedger["plan"] = [];
  let count = 0;
  for (const p of r.plan.slice(0, 500)) {
    const q = (p ?? {}) as { folder?: unknown; files?: unknown };
    if (typeof q.folder !== "string" || !REL.test(q.folder) || !Array.isArray(q.files)) continue;
    const files = q.files.filter((f): f is string => typeof f === "string" && REL.test(f)).slice(0, 50);
    count += files.length;
    if (count > MAX_FILES) break;
    plan.push({ folder: q.folder, files });
  }
  const out: DriveLedger = { batchId: r.batchId, at: r.at.slice(0, 40), plan, folders: {}, files: {}, errors: {} };
  if (typeof r.batchFolder === "string" && ID.test(r.batchFolder)) out.batchFolder = r.batchFolder;
  const folders = r.folders && typeof r.folders === "object" ? (r.folders as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(folders)) if (typeof v === "string" && ID.test(v) && plan.some((p) => p.folder === k)) out.folders[k] = v;
  const known = new Set(allPaths(out));
  const files = r.files && typeof r.files === "object" ? (r.files as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(files)) {
    const f = v as Partial<LedgerFile> | null;
    if (!known.has(k) || !f || typeof f.id !== "string" || !ID.test(f.id) || typeof f.link !== "string" || !DRIVE_LINK.test(f.link)) continue;
    out.files[k] = { id: f.id, link: f.link, size: typeof f.size === "number" && Number.isFinite(f.size) && f.size >= 0 ? f.size : 0 };
  }
  const errors = r.errors && typeof r.errors === "object" ? (r.errors as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(errors)) if (known.has(k) && typeof v === "string" && !out.files[k]) out.errors[k] = v.slice(0, 200);
  return out;
}

/**
 * Keeps the newest {@link LEDGER_KEEP} records (by `at`).
 *
 * @param all - Records by batch id.
 */
export function pruneLedgers(all: Record<string, DriveLedger>): Record<string, DriveLedger> {
  const keep = Object.values(all).sort((a, b) => b.at.localeCompare(a.at)).slice(0, LEDGER_KEEP);
  return Object.fromEntries(keep.map((l) => [l.batchId, l]));
}
