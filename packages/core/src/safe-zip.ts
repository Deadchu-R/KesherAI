/**
 * Opens a ZIP that came from outside (a `.mcpb` extension, a plugin archive) without trusting it. The central directory
 * is read first and every entry is checked before anything is inflated: how many files, how big, a name that stays
 * inside the folder (no `..`, no absolute path, no drive letter or colon, no backslash, no name Windows would trim),
 * and no symbolic links. Only then are the approved files inflated, and only into memory: the caller decides what to
 * write and where.
 */
import { unzipSync } from "./fflate-lazy.js";

/** Limits for one archive. */
export interface ZipLimits {
  /** Largest archive file (bytes). */
  archive: number;
  /** Most entries. */
  files: number;
  /** Largest single file once inflated. */
  file: number;
  /** Largest total once inflated. */
  total: number;
}

/** The limits for a `.mcpb`: servers bring their `node_modules`, so they are generous, but not unlimited. */
export const MCPB_LIMITS: ZipLimits = { archive: 200 * 1024 * 1024, files: 20_000, file: 100 * 1024 * 1024, total: 500 * 1024 * 1024 };

/** One entry of the central directory. */
interface Entry {
  name: string;
  size: number;
  packed: number;
  /** A directory entry (name ends with `/`). */
  dir: boolean;
}

/** A refused archive: the message says why, in words a user can read. */
export class ZipRefused extends Error {}

const u16 = (b: Uint8Array, o: number) => b[o]! | (b[o + 1]! << 8);
const u32 = (b: Uint8Array, o: number) => (b[o]! | (b[o + 1]! << 8) | (b[o + 2]! << 16) | (b[o + 3]! << 24)) >>> 0;

/**
 * Whether an entry name stays inside the folder it is extracted to.
 *
 * @param name - The name as stored in the archive.
 * @returns The cleaned name (with `/`), or undefined when it is not safe.
 */
export function safeEntryName(name: string): string | undefined {
  // A colon is a drive letter or an NTFS alternate data stream on Windows (`a.js:x` writes a hidden stream of `a.js`),
  // and control characters are never part of a real file name (scan 07.12).
  if (!name || [...name].some((ch) => ch < " " || ch === ":") || name.includes("\\") || name.startsWith("/")) return undefined;
  const parts = name.replace(/\/+$/, "").split("/");
  if (parts.some((p) => p === ".." || p === "" || p === ".")) return undefined;
  // Windows drops a trailing dot or space of a name, so `a.js.` and `a.js` would be one file written twice.
  if (parts.some((p) => /[. ]$/.test(p))) return undefined;
  return parts.join("/");
}

/**
 * Reads and checks the central directory.
 *
 * @param zip - The archive's bytes.
 * @param limits - What is allowed.
 * @returns The entries, all checked.
 * @throws {ZipRefused} For anything unsafe or too big.
 */
export function inspectZip(zip: Uint8Array, limits: ZipLimits = MCPB_LIMITS): Entry[] {
  if (zip.length > limits.archive) throw new ZipRefused("The file is too big to be an extension.");
  // The end-of-central-directory record: 22 bytes, followed by a comment of up to 64 KB.
  let eocd = -1;
  for (let i = zip.length - 22; i >= Math.max(0, zip.length - 22 - 65_535); i--) {
    if (u32(zip, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipRefused("This is not a valid ZIP file.");
  const count = u16(zip, eocd + 10);
  let at = u32(zip, eocd + 16);
  if (count === 0xffff || at === 0xffffffff) throw new ZipRefused("ZIP64 archives are not supported.");
  if (count > limits.files) throw new ZipRefused(`The archive has too many files (more than ${limits.files}).`);
  const out: Entry[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (at + 46 > zip.length || u32(zip, at) !== 0x02014b50) throw new ZipRefused("The ZIP file is damaged.");
    const madeBy = u16(zip, at + 4);
    const flags = u16(zip, at + 8);
    const packed = u32(zip, at + 20);
    const size = u32(zip, at + 24);
    const nameLen = u16(zip, at + 28);
    const extraLen = u16(zip, at + 30);
    const commentLen = u16(zip, at + 32);
    const external = u32(zip, at + 38);
    const raw = new TextDecoder().decode(zip.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    if (flags & 1) throw new ZipRefused("The archive is password protected.");
    const clean = safeEntryName(raw);
    if (!clean) throw new ZipRefused(`The archive has an unsafe file name: ${raw.slice(0, 80).replace(/[^\x20-\x7e֐-׿]/g, "?")}`);
    // Unix attributes sit in the top 16 bits when the archive was made on Unix (host 3): S_IFLNK is a symbolic link.
    if (madeBy >> 8 === 3 && ((external >>> 16) & 0o170000) === 0o120000) throw new ZipRefused("The archive contains a symbolic link, which is not allowed.");
    if (size > limits.file) throw new ZipRefused("A file in the archive is too big.");
    total += size;
    if (total > limits.total) throw new ZipRefused("The archive is too big once unpacked.");
    if (seen.has(clean.toLowerCase())) throw new ZipRefused("The archive has two files with the same name.");
    seen.add(clean.toLowerCase());
    out.push({ name: clean, size, packed, dir: raw.endsWith("/") });
  }
  return out;
}

/**
 * Inflates the files of an archive that passed {@link inspectZip}.
 *
 * @param zip - The archive's bytes.
 * @param limits - What is allowed.
 * @returns The files by name (directories are left out).
 * @throws {ZipRefused} When the archive is unsafe, or damaged.
 */
export function readZip(zip: Uint8Array, limits: ZipLimits = MCPB_LIMITS): Map<string, Uint8Array> {
  const entries = inspectZip(zip, limits);
  const wanted = new Set(entries.filter((e) => !e.dir).map((e) => e.name));
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip, { filter: (f) => wanted.has(f.name) });
  } catch {
    throw new ZipRefused("The ZIP file is damaged.");
  }
  const out = new Map<string, Uint8Array>();
  for (const [name, data] of Object.entries(files)) out.set(name, data);
  return out;
}
