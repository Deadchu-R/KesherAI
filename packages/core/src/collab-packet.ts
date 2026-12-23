/**
 * Collaborators without engines, step S1: the change packet. A collaborator whose KesherAI has no Unity, Unreal or
 * Godot edits stand-ins and text files, and sends one packet of changes to the main PC (docs/COLLAB_PLAN.md). The main
 * PC checks it here before anything touches a project.
 *
 * A packet is data, never a command: it is parsed against a strict shape, with count and size limits, project-relative
 * `/` paths only, no way out of the project, no executable or engine-owned files, and no personal text (Windows paths,
 * emails). Three kinds of change travel: `patch` (text edited by lines, with the hash of the file as the collaborator
 * saw it), `op` (a move/set the plugins apply to a scene), and `file` (a whole new or replaced binary, by hash and size;
 * the bytes travel beside the packet, not in it). Pure logic: no file or network access.
 */
import { createHash } from "node:crypto";
import type { AgentTool } from "@kesher/agent";

/** Packet limits (a packet is also size-limited by the channel). */
export const PACKET_LIMITS = { changes: 200, noteChars: 500, patchBytes: 1_000_000, editsPerPatch: 500, fileBytes: 50 * 1024 * 1024, pathChars: 260 } as const;

/** A collaborator's edit of one text file: replace `remove` lines from 1-based `line` with `add`. */
export interface LineEdit {
  line: number;
  remove: number;
  add: string[];
}

/** One change in a packet. */
export type PacketChange =
  | { kind: "patch"; path: string; base: string; edits: LineEdit[] }
  | { kind: "op"; engine: "unity" | "unreal" | "godot"; scene: string; op: "move" | "set"; target: string; value: Record<string, number | string | boolean> }
  | { kind: "file"; path: string; sha256: string; bytes: number };

/** A validated packet. */
export interface ChangePacket {
  /** The collaborator's name as the main PC knows her (a label, not a path). */
  from: string;
  /** The project's name on the main PC. */
  project: string;
  note: string;
  changes: PacketChange[];
}

/** The result of {@link checkPacket}: the packet, or why not (one line per problem, at most 20). */
export type PacketCheck = { ok: true; packet: ChangePacket } | { ok: false; problems: string[] };

/** Files a collaborator may never send: programs, scripts that run on their own, plugin binaries, keys. */
const BLOCKED_EXT = /\.(exe|dll|so|dylib|bat|cmd|ps1|sh|msi|com|scr|jar|lnk|vbs|js|mjs|cjs|py|uplugin|pem|key|pfx|env)$/i;
/** Folders the engine or a tool owns: never a place a collaborator writes. */
const BLOCKED_DIR = /(^|\/)(library|binaries|intermediate|saved|deriveddatacache|\.git|\.godot|\.import|node_modules|plugins|kesherai|\.kesher)(\/|$)/i;
/** Text that must never ride in a packet: a drive path, a home folder, an email address. */
const PERSONAL = /[A-Za-z]:[\\/]|\\\\|\/(?:home|users)\/[^/\s]+|[\w.+-]{1,254}@[\w-]+\.[\w.-]+/i;
/** Whether a text holds a control character (including NUL). */
const hasControl = (t: string): boolean => [...t].some((ch) => ch.charCodeAt(0) < 32);
const HASH = /^[0-9a-f]{64}$/;
const LABEL = /^[\p{L}\p{N} ._-]{1,60}$/u;
const KEY = /^[A-Za-z_][A-Za-z0-9_.]{0,59}$/;

/**
 * Whether a path is safe: project-relative, `/`-separated, inside the project, not engine-owned and not executable.
 *
 * @param path - The path as written in the packet.
 * @returns The reason it is refused, or undefined when it is fine.
 */
export function packetPathProblem(path: unknown): string | undefined {
  if (typeof path !== "string" || !path) return "a path is missing";
  if (path.length > PACKET_LIMITS.pathChars) return "a path is too long";
  if (/[\\:]/.test(path) || path.startsWith("/") || hasControl(path)) return "a path must be project-relative with / only";
  if (path.split("/").some((s) => s === ".." || s === "." || s === "")) return "a path must not leave the project";
  if (BLOCKED_DIR.test(path)) return "a path is in a folder the engine or KesherAI owns";
  if (BLOCKED_EXT.test(path)) return "a program or script file is not allowed in a packet";
  return undefined;
}

/** The SHA-256 of a text, hex: what `base` in a patch must equal for the file as it is on the main PC. */
export const textHash = (text: string): string => createHash("sha256").update(text, "utf8").digest("hex");

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isInt = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/**
 * Checks a parsed packet. Nothing is trusted: every field is tested, unknown kinds are refused, and the packet is
 * rebuilt from the fields that passed (extra fields never travel on).
 *
 * @param raw - The parsed JSON.
 * @returns The clean packet, or the problems found.
 */
export function checkPacket(raw: unknown): PacketCheck {
  const bad: string[] = [];
  const add = (m: string) => { if (bad.length < 20 && !bad.includes(m)) bad.push(m); };
  if (!isRec(raw)) return { ok: false, problems: ["the packet is not an object"] };
  const from = typeof raw.from === "string" && LABEL.test(raw.from) ? raw.from : (add("from is missing or has odd characters"), "");
  const project = typeof raw.project === "string" && LABEL.test(raw.project) ? raw.project : (add("project is missing or has odd characters"), "");
  const note = typeof raw.note === "string" ? raw.note : raw.note === undefined ? "" : (add("note must be text"), "");
  if (note.length > PACKET_LIMITS.noteChars) add("the note is too long");
  if (PERSONAL.test(note)) add("the note has a path or an email address");
  if (!Array.isArray(raw.changes) || !raw.changes.length) return { ok: false, problems: [...bad, "the packet has no changes"] };
  if (raw.changes.length > PACKET_LIMITS.changes) return { ok: false, problems: [...bad, `more than ${PACKET_LIMITS.changes} changes`] };
  const changes: PacketChange[] = [];
  let patchBytes = 0;
  raw.changes.forEach((c: unknown, i: number) => {
    const at = `change ${i + 1}`;
    if (!isRec(c)) return add(`${at} is not an object`);
    if (c.kind === "patch") {
      const p = packetPathProblem(c.path);
      if (p) return add(`${at}: ${p}`);
      if (typeof c.base !== "string" || !HASH.test(c.base)) return add(`${at}: base must be the file's sha256`);
      if (!Array.isArray(c.edits) || !c.edits.length || c.edits.length > PACKET_LIMITS.editsPerPatch) return add(`${at}: edits must be 1 to ${PACKET_LIMITS.editsPerPatch}`);
      const edits: LineEdit[] = [];
      for (const e of c.edits as unknown[]) {
        if (!isRec(e) || !isInt(e.line, 1, 10_000_000) || !isInt(e.remove, 0, 10_000_000) || !Array.isArray(e.add) || e.add.some((l) => typeof l !== "string" || /[\r\n]/.test(l))) return add(`${at}: an edit is malformed`);
        patchBytes += e.add.reduce((n: number, l) => n + Buffer.byteLength(l as string), 0);
        edits.push({ line: e.line, remove: e.remove, add: e.add as string[] });
      }
      changes.push({ kind: "patch", path: c.path as string, base: c.base, edits });
    } else if (c.kind === "op") {
      if (c.engine !== "unity" && c.engine !== "unreal" && c.engine !== "godot") return add(`${at}: unknown engine`);
      if (c.op !== "move" && c.op !== "set") return add(`${at}: unknown op`);
      const p = packetPathProblem(c.scene);
      if (p) return add(`${at}: ${p}`);
      if (typeof c.target !== "string" || !c.target || c.target.length > 200 || hasControl(c.target)) return add(`${at}: target is missing`);
      if (!isRec(c.value) || !Object.keys(c.value).length || Object.keys(c.value).length > 16) return add(`${at}: value must hold 1 to 16 fields`);
      const value: Record<string, number | string | boolean> = {};
      for (const [k, v] of Object.entries(c.value)) {
        if (!KEY.test(k) || !(typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 200 && !PERSONAL.test(v)))) return add(`${at}: value field ${k} is not allowed`);
        value[k] = v;
      }
      changes.push({ kind: "op", engine: c.engine, scene: c.scene as string, op: c.op, target: c.target, value });
    } else if (c.kind === "file") {
      const p = packetPathProblem(c.path);
      if (p) return add(`${at}: ${p}`);
      if (typeof c.sha256 !== "string" || !HASH.test(c.sha256)) return add(`${at}: sha256 is missing`);
      if (!isInt(c.bytes, 0, PACKET_LIMITS.fileBytes)) return add(`${at}: the file is too big`);
      changes.push({ kind: "file", path: c.path as string, sha256: c.sha256, bytes: c.bytes });
    } else add(`${at}: unknown kind`);
  });
  if (patchBytes > PACKET_LIMITS.patchBytes) add("the text patches are too big");
  const paths = changes.flatMap((c) => (c.kind === "op" ? [] : [c.path.toLowerCase()]));
  if (new Set(paths).size !== paths.length) add("a path appears twice");
  return bad.length ? { ok: false, problems: bad } : { ok: true, packet: { from, project, note, changes } };
}

/** The result of {@link applyPatch}. */
export type PatchResult = { ok: true; text: string } | { ok: false; reason: "clash" | "bad-edit" };

/**
 * Applies a text patch to the file's current text. A different base hash means the file changed since the collaborator
 * saw it: that is a `clash` (the existing clash sheet decides, never this code). Edits must not overlap and must stay
 * inside the file; line endings of the file are kept.
 *
 * @param current - The file as it is on the main PC now.
 * @param patch - A validated patch change.
 */
export function applyPatch(current: string, patch: Extract<PacketChange, { kind: "patch" }>): PatchResult {
  if (textHash(current) !== patch.base) return { ok: false, reason: "clash" };
  const eol = current.includes("\r\n") ? "\r\n" : "\n";
  const lines = current.split(/\r?\n/);
  const sorted = [...patch.edits].sort((a, b) => b.line - a.line);
  let floor = Infinity;
  for (const e of sorted) {
    const end = e.line - 1 + e.remove;
    if (e.line - 1 > lines.length || end > lines.length || end > floor) return { ok: false, reason: "bad-edit" };
    lines.splice(e.line - 1, e.remove, ...e.add);
    floor = e.line - 1;
  }
  return { ok: true, text: lines.join(eol) };
}

/** One line per change, for a person or the model: what the packet would do (nothing is applied). */
export function describePacket(packet: ChangePacket): string {
  const lines = packet.changes.map((c) => c.kind === "patch" ? `text patch ${c.path} (${c.edits.length} edits)` : c.kind === "op" ? `${c.engine} ${c.op} ${c.target} in ${c.scene}` : `file ${c.path} (${c.bytes} bytes)`);
  return `${packet.changes.length} changes from ${packet.from} for ${packet.project}${packet.note ? `: ${packet.note}` : ""}\n${lines.map((l) => `- ${l}`).join("\n")}`;
}

/** The `collab_packet_check` tool: a read-only check of a collaborator's packet (JSON text); applies nothing. */
export function collabPacketTools(): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "collab_packet_check",
        description: "Check a collaborator's change packet (JSON text) from a KesherAI without game engines: lists what it would change, or why it is refused (bad paths, programs, oversize, personal text). Read only; applies nothing.",
        inputSchema: { type: "object", properties: { packet: { type: "string", description: "The packet's JSON text." } }, required: ["packet"] },
      },
      run: async (input) => {
        const text = typeof input.packet === "string" ? input.packet : "";
        if (text.length > 2_000_000) return { output: "The packet is too big.", isError: true };
        let raw: unknown;
        try { raw = JSON.parse(text); } catch { return { output: "That is not valid JSON.", isError: true }; }
        const r = checkPacket(raw);
        return r.ok ? { output: `OK: ${describePacket(r.packet)}` } : { output: `Refused:\n${r.problems.map((p) => `- ${p}`).join("\n")}`, isError: true };
      },
    },
  ];
}
