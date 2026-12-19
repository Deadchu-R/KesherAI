/**
 * `unity_vfx_read` (VFX): what a Unity VFX Graph asset (`.vfx`) holds, read from the file with Unity closed. A `.vfx` is
 * Unity YAML: one document per graph object (contexts, data, parameters). This reads their names, labels, particle
 * capacities, which context feeds which and the exposed properties, so the model (and the VFX specialist, whose note
 * says "for VFX Graph the spec is written and the user starts the graph") can answer about an existing graph without
 * the editor. Authoring a graph needs a C# module compiled in a real Unity and stays open (WORK_LIST).
 *
 * The reader trusts only the field names it knows (`m_Name`, `m_Label`, `m_Data`, `m_InputFlowSlot`, `m_ExposedName`,
 * `capacity`); anything else in the file is ignored, and a file with no recognisable contexts says so.
 *
 * Safety: only `.vfx` files inside the project's `Assets` or `Packages` folder, a plain file (no link), at most 8 MB.
 */
import { lstat, readFile, readdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@kesher/agent";

/** The biggest `.vfx` file read. */
export const MAX_VFX_BYTES = 8 * 1024 * 1024;
const MAX_LIST = 100;
const MAX_CONTEXTS = 400;

/** A recognised VFX op-script command name. */
export type VfxOpName =
  | "clone_template"
  | "add_context"
  | "add_block"
  | "add_operator"
  | "set_slot"
  | "link"
  | "add_parameter"
  | "compile";

/** One parsed line of a VFX op-script. */
export interface VfxOp {
  /** Line number (1-based) in the original script. */
  line: number;
  /** The raw text of the line, trimmed. */
  raw: string;
  /** The command name, or undefined when the line is blank / comment / unparseable. */
  name?: VfxOpName;
  /** Positional arguments after the command name. */
  args: string[];
  /** Why this line could not be parsed as a valid op (undefined when it is fine). */
  error?: string;
}

const VFX_OP_NAMES: ReadonlySet<string> = new Set<VfxOpName>([
  "clone_template",
  "add_context",
  "add_block",
  "add_operator",
  "set_slot",
  "link",
  "add_parameter",
  "compile",
]);

/** The result of parsing a VFX op-script. */
export interface VfxOpScript {
  /** Every line, parsed (including blanks and comments, which have no name). */
  ops: VfxOp[];
  /** Lines that could not be parsed or use an unknown command. */
  errors: VfxOp[];
}

/**
 * Splits an op-script line into tokens, respecting double-quoted strings.
 *
 * @param line - The raw line text.
 * @returns The tokens, or undefined when the line is blank or a comment.
 */
function tokenizeOpLine(line: string): string[] | undefined {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith("#") || trimmed.startsWith("//")) return undefined;
  const tokens: string[] = [];
  let cur = "";
  let inQuote = false;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (ch === '"') {
      inQuote = !inQuote;
      continue;
    }
    if (!inQuote && /\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = "";
      }
      continue;
    }
    cur += ch;
  }
  if (cur) tokens.push(cur);
  return tokens.length ? tokens : undefined;
}

/**
 * Parses a line-based VFX op-script into structured ops.
 *
 * The script is the DSL described in the KesherAI VFX Graph research: one command per line,
 * positional arguments separated by whitespace, double quotes for values that contain spaces.
 * Blank lines and lines starting with `#` or `//` are kept in {@link VfxOpScript.ops} without
 * a name so callers can reproduce the original line numbers, but they do not appear in
 * {@link VfxOpScript.errors}.
 *
 * This parser validates syntax only; it does not execute the ops against a `.vfx` asset
 * (that requires the Unity Editor bridge).
 *
 * @param script - The op-script text.
 * @returns The parsed ops and any lines that failed validation.
 */
export function parseVfxOpScript(script: string): VfxOpScript {
  const ops: VfxOp[] = [];
  const errors: VfxOp[] = [];
  const lines = script.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    const tokens = tokenizeOpLine(raw);
    if (!tokens) {
      ops.push({ line: i + 1, raw, args: [] });
      continue;
    }
    const [name, ...args] = tokens;
    if (!name || !VFX_OP_NAMES.has(name)) {
      const op: VfxOp = { line: i + 1, raw, args: args ?? [], error: `Unknown command "${name ?? ""}".` };
      ops.push(op);
      errors.push(op);
      continue;
    }
    const op: VfxOp = { line: i + 1, raw, name: name as VfxOpName, args };
    ops.push(op);
    if (name === "compile" && args.length > 0) {
      op.error = "compile takes no arguments.";
      errors.push(op);
    } else if (name !== "compile" && args.length === 0) {
      op.error = `${name} requires at least one argument.`;
      errors.push(op);
    }
  }
  return { ops, errors };
}

/** The stage of a context in a system. */
export type VfxStage = "spawn" | "initialize" | "update" | "output" | "event" | "other";

/** One context (a block of the graph that runs at one stage). */
export interface VfxContext {
  /** The graph object's id inside the file. */
  id: string;
  stage: VfxStage;
  /** The type's name as saved (`VFXBasicUpdate`, `VFXQuadOutput`, …). */
  type: string;
  /** The title the user gave it (empty when none). */
  label: string;
  /** The ids of the contexts it feeds. */
  to: string[];
  /** The data object it shares with the other contexts of its system (empty for a spawner). */
  data: string;
}

/** One particle system: the contexts that share a data object. */
export interface VfxSystem {
  /** Particle capacity (max alive at once) when the file says; undefined otherwise. */
  capacity?: number | undefined;
  contexts: VfxContext[];
}

/** What a `.vfx` file holds. */
export interface VfxGraph {
  systems: VfxSystem[];
  /** Spawn contexts (they have no data of their own), each with the contexts they start. */
  spawners: VfxContext[];
  /** The names of the properties exposed to the editor and to scripts. */
  exposed: string[];
}

/** The stage a saved type name belongs to. */
export function vfxStage(type: string): VfxStage {
  const t = type.toLowerCase();
  if (/spawner/.test(t)) return "spawn";
  if (/initialize/.test(t)) return "initialize";
  if (/update/.test(t)) return "update";
  if (/output/.test(t)) return "output";
  if (/event/.test(t)) return "event";
  return "other";
}

const isContextType = (name: string): boolean => /^VFX(Basic|Static|Subgraph)?\w*(Spawner|Initialize|Update|Output|Event)\w*$/i.test(name) || /Output$/.test(name);

/** The documents of a Unity YAML file: `--- !u!114 &123` then its lines. */
function documents(text: string): { id: string; lines: string[] }[] {
  const out: { id: string; lines: string[] }[] = [];
  let cur: { id: string; lines: string[] } | undefined;
  for (const raw of text.split(/\r?\n/)) {
    const head = /^--- !u!\d+ &(-?\d+)/.exec(raw);
    if (head) {
      cur = { id: head[1]!, lines: [] };
      out.push(cur);
    } else if (cur && cur.lines.length < 4000) cur.lines.push(raw);
  }
  return out;
}

const scalar = (lines: readonly string[], key: string): string => {
  const prefix = `  ${key}:`;
  const l = lines.find((x) => x.startsWith(prefix));
  return l ? l.slice(prefix.length).trim().replace(/^["']|["']$/g, "") : "";
};

/** The `fileID`s inside a flow-slot block (`  m_OutputFlowSlot:` until the next two-space key). */
function slotTargets(lines: readonly string[], key: string): string[] {
  const out: string[] = [];
  let inside = false;
  for (const l of lines) {
    if (l.startsWith(`  ${key}:`)) inside = true;
    else if (inside && /^ {2}[^\s-]/.test(l)) inside = false;
    else if (inside) {
      const m = /context: \{fileID: (-?\d+)\}/.exec(l);
      if (m && m[1] !== "0") out.push(m[1]!);
    }
  }
  return out;
}

/**
 * Reads a `.vfx` file's text.
 *
 * @param text - The file's Unity YAML.
 * @returns The systems, spawners and exposed properties (empty lists when nothing is recognised).
 */
export function readVfxGraph(text: string): VfxGraph {
  const docs = documents(text);
  const capacity = new Map<string, number>();
  const exposed: string[] = [];
  const contexts: VfxContext[] = [];
  for (const d of docs) {
    const cap = Number(scalar(d.lines, "capacity"));
    if (Number.isInteger(cap) && cap > 0) capacity.set(d.id, cap);
    const exp = scalar(d.lines, "m_ExposedName");
    if (exp && scalar(d.lines, "m_Exposed") !== "0" && !exposed.includes(exp) && exposed.length < MAX_LIST) exposed.push(exp);
    const type = scalar(d.lines, "m_Name");
    if (!type || !isContextType(type) || contexts.length >= MAX_CONTEXTS) continue;
    const data = /fileID: (-?\d+)/.exec(scalar(d.lines, "m_Data"))?.[1] ?? "";
    contexts.push({ id: d.id, stage: vfxStage(type), type, label: scalar(d.lines, "m_Label").slice(0, 80), to: slotTargets(d.lines, "m_OutputFlowSlot"), data: data === "0" ? "" : data });
  }
  const byData = new Map<string, VfxContext[]>();
  for (const c of contexts) if (c.data && c.stage !== "spawn") byData.set(c.data, [...(byData.get(c.data) ?? []), c]);
  const order: Record<VfxStage, number> = { spawn: 0, event: 0, initialize: 1, update: 2, output: 3, other: 4 };
  const systems = [...byData.entries()].map(([data, list]) => ({ capacity: capacity.get(data), contexts: list.sort((a, b) => order[a.stage] - order[b.stage]) }));
  return { systems, spawners: contexts.filter((c) => c.stage === "spawn" || c.stage === "event"), exposed };
}

/**
 * The graph in words, short enough for the chat.
 *
 * @param name - The file's name.
 * @param g - The graph.
 */
export function describeVfxGraph(name: string, g: VfxGraph): string {
  if (!g.systems.length && !g.spawners.length && !g.exposed.length) return `${name}: no VFX Graph contexts found in this file (is it a .vfx made by VFX Graph?).`;
  const lines = [`${name}: ${g.systems.length} system(s), ${g.spawners.length} spawn/event context(s), ${g.exposed.length} exposed propert${g.exposed.length === 1 ? "y" : "ies"}.`];
  const titleOf = (c: VfxContext) => (c.label ? `${c.label} (${c.type})` : c.type);
  for (const s of g.spawners) lines.push(`- ${s.stage}: ${titleOf(s)}${s.to.length ? ` -> starts ${s.to.length} context(s)` : ""}`);
  g.systems.forEach((s, i) => lines.push(`- system ${i + 1}${s.capacity ? `, capacity ${s.capacity}` : ""}: ${s.contexts.map(titleOf).join(" -> ")}`));
  if (g.exposed.length) lines.push(`- exposed: ${g.exposed.join(", ")}`);
  return lines.join("\n");
}

/**
 * The path of a `.vfx` file inside the project, or why it is not allowed.
 *
 * @param project - The project folder.
 * @param file - The path the model gave (relative to the project, `/` or `\`).
 */
export function vfxPath(project: string, file: string): string | { error: string } {
  const rel = file.trim().replace(/\\/g, "/");
  if (!/\.vfx$/i.test(rel)) return { error: "Give a .vfx file under Assets/ or Packages/." };
  if (/^([a-z]:|\/)/i.test(rel) || rel.split("/").includes("..")) return { error: "Give the path inside the project (Assets/...), not an outside path." };
  if (!/^(Assets|Packages)\//.test(rel)) return { error: "Only files under Assets/ or Packages/ are read." };
  const full = resolve(project, ...rel.split("/"));
  const back = relative(resolve(project), full);
  return back.startsWith("..") || back.split(sep).includes("..") ? { error: "That path leaves the project." } : full;
}

/** The `.vfx` files under Assets (at most {@link MAX_LIST}), project-relative with `/`. */
async function listVfx(project: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8 || found.length >= MAX_LIST) return;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (found.length >= MAX_LIST) return;
      const p = join(dir, e.name);
      if (e.isDirectory()) await walk(p, depth + 1);
      else if (e.isFile() && /\.vfx$/i.test(e.name)) found.push(relative(project, p).split(sep).join("/"));
    }
  };
  await walk(join(project, "Assets"), 0);
  return found.sort();
}

/**
 * The `unity_vfx_read` tool.
 *
 * @param project - The active Unity project folder.
 * @param need - Throws the "pick a project first" message when there is none.
 */
export function unityVfxReadTools(project: () => string | undefined, need: () => void): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "unity_vfx_read",
        description: "Read a Unity VFX Graph asset (.vfx) from the project with Unity closed: its systems (spawn, initialize, update, output contexts, particle capacity) and the exposed properties. Without a file, lists the project's .vfx files. Read only.",
        inputSchema: { type: "object", properties: { file: { type: "string", description: "Project path such as Assets/VFX/Fire.vfx; leave out to list the .vfx files." } } },
      },
      run: async (input) => {
        need();
        const root = project()!;
        const file = typeof input.file === "string" ? input.file : "";
        if (!file.trim()) {
          const all = await listVfx(root);
          return { output: all.length ? `${all.length} VFX Graph file(s):\n${all.join("\n")}` : "No .vfx files under Assets/." };
        }
        const full = vfxPath(root, file);
        if (typeof full !== "string") return { output: full.error };
        const st = await lstat(full).catch(() => undefined);
        if (!st) return { output: `${file} was not found in the project.` };
        if (!st.isFile()) return { output: "That is not a plain file." };
        if (st.size > MAX_VFX_BYTES) return { output: `That file is ${Math.round(st.size / 1048576)} MB; only files up to ${MAX_VFX_BYTES / 1048576} MB are read.` };
        const text = await readFile(full, "utf8");
        return { output: describeVfxGraph(file.split(/[\\/]/).pop() ?? file, readVfxGraph(text)) };
      },
    },
  ];
}
