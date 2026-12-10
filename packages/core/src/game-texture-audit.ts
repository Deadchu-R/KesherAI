/**
 * `game_texture_audit` (Unity, Unreal, Godot): which picture files in a game project are too big for the phone it is
 * made for, read from the files' own headers with the editor closed. An oversized or odd-sized texture is the commonest
 * reason a mobile build runs out of memory or loses its compression, and the engines only say so at build time.
 *
 * Only the first bytes of each file are read (PNG, JPEG, TGA, BMP, DDS, PSD: width and height), so a project of
 * thousands of pictures is checked in a moment and nothing is decoded. Per picture the audit flags: longer side above
 * the tier's limit, sides that are not a multiple of 4 (block compression such as ASTC/ETC2 needs it), not a power of
 * two (Unity and Unreal build mip maps and some mobile formats only for powers of two; Godot does not care, so it is
 * not flagged there), and a file over {@link BIG_FILE_BYTES} on disk. It also adds up the memory a picture takes on the
 * GPU: raw RGBA8 and ASTC 6x6, each with its mip chain, against a guideline per tier. The numbers are estimates.
 *
 * Safety: read only; the project folder must hold a Unity, Unreal or Godot project file; at most {@link MAX_FILES}
 * pictures are looked at, folders are walked to {@link MAX_DEPTH}, symbolic links are not followed, and the engines'
 * caches (`Library`, `Intermediate`, `.godot`, ...) are skipped.
 */
import { open, readdir, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@kesher/agent";

/** The most pictures read in one audit. */
export const MAX_FILES = 6000;
/** The deepest folder walked. */
export const MAX_DEPTH = 14;
/** A picture file bigger than this on disk is named (it is also a big download and import). */
export const BIG_FILE_BYTES = 8 * 1024 * 1024;
/** How many bytes of a file are read to find its size (a JPEG's size can sit after a thumbnail). */
const HEAD_BYTES = 256 * 1024;
const MAX_REPORT = 12;

/** Folders that hold an engine's own caches or other people's code, never the project's pictures. */
const SKIP_DIRS = new Set(["library", "temp", "obj", "logs", "intermediate", "saved", "binaries", "deriveddatacache", "node_modules", "builds", "build", "packages"]);

/** The phone classes (as in the phone list) and the plain desktop. */
export type TextureTarget = "low" | "mid" | "high" | "desktop";

/** What one target allows (guidelines for a mobile game, not hard limits). */
export interface TextureBudget {
  /** The longest side of one picture, in pixels. */
  maxSide: number;
  /** Compressed (ASTC 6x6) texture memory for the whole project's pictures, in MB. */
  memoryMB: number;
}

/** The guideline per target. */
export const TEXTURE_BUDGETS: Record<TextureTarget, TextureBudget> = {
  low: { maxSide: 1024, memoryMB: 120 },
  mid: { maxSide: 2048, memoryMB: 250 },
  high: { maxSide: 2048, memoryMB: 500 },
  desktop: { maxSide: 4096, memoryMB: 2000 },
};

/** Which engine the folder belongs to. */
export type GameEngine = "unity" | "unreal" | "godot";

/** One picture found. */
export interface TextureInfo {
  /** Project-relative path, `/`. */
  path: string;
  width: number;
  height: number;
  /** Bytes on disk. */
  bytes: number;
}

/** One finding about a picture. */
export interface TextureIssue {
  path: string;
  /** `big`: above the tier's limit. `odd`: not a multiple of 4. `npot`: not a power of two. `file`: big file on disk. */
  kind: "big" | "odd" | "npot" | "file";
  text: string;
}

/** What an audit found. */
export interface TextureAudit {
  engine: GameEngine;
  target: TextureTarget;
  /** Pictures whose size was read. */
  pictures: number;
  /** Pictures that could not be read (damaged, or a format with no reader). */
  unreadable: number;
  rawMB: number;
  compressedMB: number;
  issues: TextureIssue[];
  /** The heaviest pictures by compressed size, most first. */
  heaviest: Array<TextureInfo & { mb: number }>;
  /** True when {@link MAX_FILES} was reached and the rest were not read. */
  truncated: boolean;
}

const be32 = (b: Buffer, o: number): number => b.readUInt32BE(o);

/**
 * The pixel size of a picture, read from its first bytes.
 *
 * @param head - The start of the file.
 * @returns Width and height, or undefined when the format is not known or the header is cut/damaged.
 */
export function imageSize(head: Buffer): { width: number; height: number } | undefined {
  if (head.length >= 24 && head.readUInt32BE(0) === 0x89504e47 && head.toString("ascii", 12, 16) === "IHDR") return { width: be32(head, 16), height: be32(head, 20) };
  if (head.length >= 4 && head[0] === 0xff && head[1] === 0xd8) {
    // JPEG: walk the segments to the first start-of-frame marker.
    let o = 2;
    while (o + 9 < head.length) {
      if (head[o] !== 0xff) { o++; continue; }
      const m = head[o + 1]!;
      if (m === 0xff) { o++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { o += 2; continue; }
      const len = head.readUInt16BE(o + 2);
      if (len < 2) return undefined;
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: head.readUInt16BE(o + 5), width: head.readUInt16BE(o + 7) };
      o += 2 + len;
    }
    return undefined;
  }
  if (head.length >= 26 && head.toString("ascii", 0, 2) === "BM") return { width: Math.abs(head.readInt32LE(18)), height: Math.abs(head.readInt32LE(22)) };
  if (head.length >= 20 && head.toString("ascii", 0, 4) === "DDS ") return { height: head.readUInt32LE(12), width: head.readUInt32LE(16) };
  if (head.length >= 22 && head.toString("ascii", 0, 4) === "8BPS") return { height: be32(head, 14), width: be32(head, 18) };
  return undefined;
}

/**
 * The size of a TGA (it has no magic number, so only the file name says it is one): the header is 18 bytes with the
 * image type at 2 and width/height at 12 and 14.
 */
export function tgaSize(head: Buffer): { width: number; height: number } | undefined {
  if (head.length < 18) return undefined;
  const type = head[2]!;
  if (![1, 2, 3, 9, 10, 11].includes(type)) return undefined;
  const width = head.readUInt16LE(12);
  const height = head.readUInt16LE(14);
  return width && height ? { width, height } : undefined;
}

/** Whether a number is a power of two. */
export const isPow2 = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;

/**
 * Memory one picture takes on the GPU with its whole mip chain (the chain adds a third).
 *
 * @returns Bytes raw (RGBA8) and compressed (ASTC 6x6, 3.56 bits a pixel).
 */
export function textureBytes(width: number, height: number): { raw: number; compressed: number } {
  const px = width * height * (4 / 3);
  return { raw: px * 4, compressed: px * (128 / 36 / 8) };
}

/** The engine a folder belongs to, from its project file, or undefined. */
export async function engineOf(root: string): Promise<GameEngine | undefined> {
  const has = (p: string): Promise<boolean> => stat(join(root, p)).then(() => true, () => false);
  if (await has("ProjectSettings/ProjectVersion.txt")) return "unity";
  if (await has("project.godot")) return "godot";
  const entries = await readdir(root).catch(() => [] as string[]);
  return entries.some((e) => /\.uproject$/i.test(e)) ? "unreal" : undefined;
}

/**
 * Audits a project's pictures.
 *
 * @param project - The project folder (it must hold a Unity, Unreal or Godot project file).
 * @param target - The phone class to measure against; default `mid`.
 * @throws When the folder is not a game project.
 */
export async function auditTextures(project: string, target: TextureTarget = "mid"): Promise<TextureAudit> {
  const root = resolve(project);
  const engine = await engineOf(root);
  if (!engine) throw new Error("That folder is not a Unity, Unreal or Godot project.");
  const budget = TEXTURE_BUDGETS[target];
  const found: string[] = [];
  let truncated = false;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > MAX_DEPTH || truncated) return;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) {
        if (e.name.startsWith(".") || SKIP_DIRS.has(e.name.toLowerCase())) continue;
        await walk(join(dir, e.name), depth + 1);
      } else if (e.isFile() && /\.(png|jpe?g|tga|bmp|dds|psd)$/i.test(e.name)) {
        if (found.length >= MAX_FILES) { truncated = true; return; }
        found.push(join(dir, e.name));
      }
    }
  };
  await walk(root, 0);
  const out: TextureAudit = { engine, target, pictures: 0, unreadable: 0, rawMB: 0, compressedMB: 0, issues: [], heaviest: [], truncated };
  const infos: Array<TextureInfo & { mb: number }> = [];
  for (const f of found.sort()) {
    const rel = relative(root, f).split(sep).join("/");
    let head: Buffer;
    let bytes: number;
    try {
      const fh = await open(f, "r");
      try {
        bytes = (await fh.stat()).size;
        head = Buffer.alloc(Math.min(bytes, HEAD_BYTES));
        await fh.read(head, 0, head.length, 0);
      } finally {
        await fh.close();
      }
    } catch {
      out.unreadable++;
      continue;
    }
    const size = /\.tga$/i.test(f) ? tgaSize(head) : imageSize(head);
    if (!size || !size.width || !size.height || size.width > 65535 || size.height > 65535) { out.unreadable++; continue; }
    out.pictures++;
    const { raw, compressed } = textureBytes(size.width, size.height);
    out.rawMB += raw / 1048576;
    out.compressedMB += compressed / 1048576;
    infos.push({ path: rel, width: size.width, height: size.height, bytes, mb: compressed / 1048576 });
    const side = Math.max(size.width, size.height);
    if (side > budget.maxSide) out.issues.push({ path: rel, kind: "big", text: `${size.width}x${size.height}, above ${budget.maxSide} for this target` });
    if (size.width % 4 || size.height % 4) out.issues.push({ path: rel, kind: "odd", text: `${size.width}x${size.height}, a side is not a multiple of 4 (block compression needs it)` });
    else if (engine !== "godot" && (!isPow2(size.width) || !isPow2(size.height))) out.issues.push({ path: rel, kind: "npot", text: `${size.width}x${size.height}, not a power of two (no mip maps on some phones)` });
    if (bytes > BIG_FILE_BYTES) out.issues.push({ path: rel, kind: "file", text: `${(bytes / 1048576).toFixed(1)} MB on disk` });
  }
  out.heaviest = infos.sort((a, b) => b.mb - a.mb).slice(0, 5);
  return out;
}

/** The audit in words, short enough for the chat. */
export function describeAudit(a: TextureAudit): string {
  const budget = TEXTURE_BUDGETS[a.target];
  const mem = `${a.pictures} picture(s) in a ${a.engine} project, about ${Math.round(a.compressedMB)} MB on the GPU compressed (ASTC 6x6) or ${Math.round(a.rawMB)} MB raw, mip maps included; guideline for "${a.target}": ${budget.memoryMB} MB, longest side ${budget.maxSide}.`;
  const notes = [a.unreadable ? `${a.unreadable} file(s) could not be read.` : "", a.truncated ? `Stopped at ${MAX_FILES} pictures.` : "", a.compressedMB > budget.memoryMB ? "Over the memory guideline." : ""].filter(Boolean);
  const lines = [mem, ...notes];
  if (a.heaviest.length) lines.push(`Heaviest: ${a.heaviest.map((h) => `${h.path} (${h.width}x${h.height}, ~${h.mb.toFixed(1)} MB)`).join("; ")}`);
  if (!a.issues.length) lines.push("No problems found in the sizes.");
  else {
    lines.push(`${a.issues.length} finding(s):`);
    lines.push(...a.issues.slice(0, MAX_REPORT).map((i) => `- ${i.path}: ${i.text}`));
    if (a.issues.length > MAX_REPORT) lines.push(`…and ${a.issues.length - MAX_REPORT} more`);
  }
  return lines.join("\n");
}

/**
 * The `game_texture_audit` tool.
 *
 * @param current - The project folder in use in this chat, when there is one.
 */
export function gameTextureAuditTool(current: () => string | undefined): AgentTool {
  return {
    risk: "read",
    spec: {
      name: "game_texture_audit",
      description: "Check a Unity, Unreal or Godot project's pictures (PNG, JPEG, TGA, BMP, DDS, PSD) against a phone class with the engine closed: too-large textures, sides that are not a multiple of 4 or a power of two, huge files, and the GPU memory they add up to (raw and compressed). Reads only the file headers. Use before a mobile build or when a game runs out of memory.",
      inputSchema: {
        type: "object",
        properties: {
          project: { type: "string", description: "The project folder; leave out to use the project in use." },
          target: { type: "string", enum: ["low", "mid", "high", "desktop"], description: "The phone class to measure against (default mid)." },
        },
      },
    },
    async run(input) {
      const dir = typeof input.project === "string" && input.project.trim() ? input.project.trim() : current();
      if (!dir) return { output: "Give the project folder, or open a game project first.", isError: true };
      const target = (["low", "mid", "high", "desktop"] as const).find((t) => t === input.target) ?? "mid";
      try {
        return { output: describeAudit(await auditTextures(dir, target)) };
      } catch (e) {
        return { output: e instanceof Error ? e.message : "The audit failed.", isError: true };
      }
    },
  };
}
