/**
 * `unity_project_check` (Unity): finds references to assets that no longer exist in a Unity project, with the editor
 * closed. Unity saves scenes (`.unity`) and prefabs (`.prefab`) as text YAML and points at other assets by GUID
 * (`{fileID: 11500000, guid: 0123…, type: 3}`); every asset has a `.meta` file that holds its GUID. A file deleted or
 * moved without its `.meta` leaves a reference that shows up only as "Missing (Mono Script)" or a pink material in the
 * editor. This lists those references (which scene/prefab, what kind) so the model can fix them before a run.
 *
 * The GUID index is read from `.meta` files in `Assets/`, `Packages/` and `Library/PackageCache/` (package assets live
 * there); built-in GUIDs (all zeros and the `0000000000000000e000…`/`f000…` ones) are never reported. A scene or
 * prefab that is not text YAML (binary serialization) is counted as skipped.
 *
 * Safety: read only; at most {@link MAX_METAS} `.meta` and {@link MAX_FILES} scene/prefab files of at most
 * {@link MAX_FILE_BYTES} each are read; symbolic links are not followed.
 */
import { lstat, readFile, readdir } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@kesher/agent";

/** The most `.meta` files read to build the GUID index. */
export const MAX_METAS = 60_000;
/** The most scenes/prefabs read in one check. */
export const MAX_FILES = 3000;
/** The biggest scene/prefab read; larger ones are counted as skipped. */
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
const MAX_REPORT = 40;

/** One reference that leads nowhere. */
export interface MissingRef {
  /** The scene/prefab that holds it (project-relative, `/`). */
  from: string;
  /** The GUID that no `.meta` file owns. */
  guid: string;
  /** `script` when it is a component's script (a "Missing (Mono Script)"), otherwise any other asset. */
  kind: "script" | "asset";
  /** How many times the file points at it. */
  count: number;
}

/** What a check found. */
export interface UnityCheck {
  scanned: number;
  skipped: number;
  missing: MissingRef[];
  /** True when a cap was hit and part of the project was not read. */
  truncated: boolean;
}

/** The GUID of a `.meta` file's text (`guid: <32 hex>`), lower case, or undefined. */
export function metaGuid(text: string): string | undefined {
  const m = /^guid:\s*([0-9a-fA-F]{32})\b/m.exec(text);
  return m ? m[1]!.toLowerCase() : undefined;
}

/** Whether a GUID is one of Unity's built-in resources (never in a `.meta`). */
export function isBuiltinGuid(guid: string): boolean {
  return /^0{32}$/.test(guid) || /^0{16}[ef]0{15}$/.test(guid);
}

/**
 * The GUID references of a scene/prefab text with how often each occurs. A reference is a flow mapping with a `guid:`
 * and a `type:`; `m_Script:` lines are the component scripts, so they are told apart.
 */
export function guidRefs(text: string): { guid: string; kind: "script" | "asset"; count: number }[] {
  const found = new Map<string, { guid: string; kind: "script" | "asset"; count: number }>();
  for (const m of text.matchAll(/^[ \t]*(?:-[ \t]*)?(?:(\w+):[ \t]*)?\{[^}\n]*\bguid:\s*([0-9a-fA-F]{32})\b[^}\n]*\}/gm)) {
    const guid = m[2]!.toLowerCase();
    const kind = m[1] === "m_Script" ? "script" : "asset";
    const key = `${kind}:${guid}`;
    const have = found.get(key);
    if (have) have.count++;
    else found.set(key, { guid, kind, count: 1 });
  }
  return [...found.values()];
}

/** Lists files under a folder whose names match, never following links, to a depth limit. */
async function walk(dir: string, match: (name: string) => boolean, max: number, out: string[], depth = 0): Promise<boolean> {
  if (depth > 20) return false;
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.isSymbolicLink()) continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (await walk(p, match, max, out, depth + 1)) return true;
    } else if (e.isFile() && match(e.name)) {
      if (out.length >= max) return true;
      out.push(p);
    }
  }
  return false;
}

/**
 * Checks a project folder.
 *
 * @param project - The folder that holds `Assets/` (and `ProjectSettings/`).
 */
export async function checkUnityProject(project: string): Promise<UnityCheck> {
  const root = resolve(project);
  const result: UnityCheck = { scanned: 0, skipped: 0, missing: [], truncated: false };
  const metas: string[] = [];
  for (const sub of ["Assets", "Packages", join("Library", "PackageCache")]) {
    if (await walk(join(root, sub), (n) => n.endsWith(".meta"), MAX_METAS, metas)) result.truncated = true;
  }
  const known = new Set<string>();
  for (const f of metas) {
    const st = await lstat(f).catch(() => undefined);
    if (!st || st.size > 64 * 1024) continue;
    const g = metaGuid(await readFile(f, "utf8").catch(() => ""));
    if (g) known.add(g);
  }
  const files: string[] = [];
  if (await walk(join(root, "Assets"), (n) => /\.(unity|prefab)$/i.test(n), MAX_FILES, files)) result.truncated = true;
  for (const f of files.sort()) {
    const rel = relative(root, f).split(sep).join("/");
    const st = await lstat(f).catch(() => undefined);
    if (!st || st.size > MAX_FILE_BYTES) { result.skipped++; continue; }
    const text = await readFile(f, "utf8");
    // Binary-serialized scenes do not start with the YAML header.
    if (!text.startsWith("%YAML")) { result.skipped++; continue; }
    result.scanned++;
    for (const r of guidRefs(text)) {
      if (isBuiltinGuid(r.guid) || known.has(r.guid)) continue;
      result.missing.push({ from: rel, guid: r.guid, kind: r.kind, count: r.count });
    }
  }
  return result;
}

/** The check in words, short enough for the chat. */
export function describeUnityCheck(c: UnityCheck): string {
  const head = `Checked ${c.scanned} scene/prefab file(s)${c.skipped ? `, ${c.skipped} not read (binary or too big)` : ""}${c.truncated ? ", stopped at a size limit" : ""}.`;
  if (!c.missing.length) return `${head} No references to missing assets.`;
  const scripts = c.missing.filter((m) => m.kind === "script").length;
  const shown = c.missing.slice(0, MAX_REPORT).map((m) => `- ${m.from}: ${m.kind === "script" ? "missing script" : "missing asset"} ${m.guid}${m.count > 1 ? ` (x${m.count})` : ""}`);
  const more = c.missing.length > MAX_REPORT ? [`…and ${c.missing.length - MAX_REPORT} more`] : [];
  return [`${head} ${c.missing.length} missing reference(s), ${scripts} of them scripts:`, ...shown, ...more].join("\n");
}

/**
 * The `unity_project_check` tool.
 *
 * @param project - The open project's folder, when there is one.
 * @param need - Throws when no project is connected.
 */
export function unityProjectCheckTools(project: () => string | undefined, need: () => void): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "unity_project_check",
        description: "Find references to deleted or moved assets in a Unity project with Unity closed: scenes and prefabs whose script or asset GUID no .meta file owns (\"Missing (Mono Script)\", pink materials). Read only. Use after moving or deleting files, before a build.",
        inputSchema: { type: "object", properties: {} },
      },
      run: async () => {
        need();
        return { output: describeUnityCheck(await checkUnityProject(project()!)) };
      },
    },
  ];
}
