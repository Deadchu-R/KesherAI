/**
 * `unreal_project_check` (Unreal): finds the two commonest "it will not open or build" faults of an Unreal project from
 * its text files, with the editor closed. (1) A module named in the `.uproject` whose `Source/<Module>/` folder or
 * `<Module>.Build.cs` is missing (the build stops at once). (2) A map named in `Config/DefaultEngine.ini` (startup, default,
 * server and transition maps) or in the `MapsToCook` list of `Config/DefaultGame.ini` that has no `.umap` in `Content/`
 * (the editor opens an empty level, a packaged game shows a black screen).
 *
 * Also exposes a UE4.27 preflight check: validates that `PythonScriptPlugin` and `EditorScriptingUtilities` are enabled
 * in the `.uproject` and that `bEnableRemoteExecution=True` is set under `[/Script/PythonScript.PythonScriptPluginSettings]`
 * in `Config/DefaultEngine.ini`. The companion patcher writes the missing pieces while keeping a `.kesher-backup` of each
 * touched file and leaving every other INI section untouched.
 *
 * Only `/Game/...` paths are checked (plugin content mounts are not guessed), every path is kept inside `Content/`.
 *
 * Safety: read only unless the patcher is called; each file read is at most {@link MAX_FILE_BYTES}.
 */
import { existsSync } from "node:fs";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { setIniKey } from "./unreal-install.js";

/** The biggest text file read. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_REPORT = 40;
/** The ini keys whose value is a map. */
const MAP_KEYS = ["EditorStartupMap", "GameDefaultMap", "ServerDefaultMap", "TransitionMap", "LocalMapOptions"];

/** One fault found. */
export interface UnrealFault {
  kind: "module" | "map";
  /** The file that names the thing (project-relative, `/`). */
  from: string;
  /** What is missing (a module name or a `/Game/...` path). */
  what: string;
}

/** What a check found. */
export interface UnrealCheck {
  modules: number;
  maps: number;
  faults: UnrealFault[];
}

/** The module names of a `.uproject` text (empty when it is not valid JSON). */
export function uprojectModules(text: string): string[] {
  try {
    const mods = (JSON.parse(text) as { Modules?: { Name?: unknown }[] }).Modules;
    return Array.isArray(mods) ? mods.map((m) => m?.Name).filter((n): n is string => typeof n === "string" && /^\w+$/.test(n)) : [];
  } catch { return []; }
}

/** The `/Game/...` map paths named in an ini text: the map keys of `DefaultEngine.ini` and every `MapsToCook` `FilePath`. */
export function iniMapPaths(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/^\s*[+-]?(\w+)\s*=\s*(.+?)\s*$/gm)) {
    const key = m[1]!;
    if (MAP_KEYS.includes(key)) { const v = /^\/Game\/[^\s,"()]+/.exec(m[2]!)?.[0]; if (v) out.add(v); }
    else if (key === "MapsToCook") for (const f of m[2]!.matchAll(/FilePath="(\/Game\/[^"]+)"/g)) out.add(f[1]!);
  }
  return [...out];
}

/** The `.umap` file of a `/Game/Maps/L.L` (or `/Game/Maps/L`) path inside `Content/`, or undefined when it would leave it. */
export function mapFile(content: string, path: string): string | undefined {
  const parts = path.slice("/Game/".length).split(".")[0]!.split("/");
  if (parts.some((p) => !p || p === "..")) return undefined;
  const full = resolve(content, ...parts) + ".umap";
  const back = relative(content, full);
  return back.startsWith("..") || back.split(sep).includes("..") ? undefined : full;
}

/** The result of a UE4.27 preflight check. */
export interface Ue4Preflight {
  /** PythonScriptPlugin is enabled in the .uproject. */
  pythonPlugin: boolean;
  /** EditorScriptingUtilities is enabled in the .uproject. */
  editorUtils: boolean;
  /** bEnableRemoteExecution=True is set under [/Script/PythonScript.PythonScriptPluginSettings] in DefaultEngine.ini. */
  remoteExec: boolean;
  /** True when all three requirements are met. */
  ok: boolean;
}

/** Required plugins for UE4.27 AI automation. */
const UE4_REQUIRED_PLUGINS = ["PythonScriptPlugin", "EditorScriptingUtilities"];
/** The INI section and key for remote execution. */
const UE4_REMOTE_SECTION = "[/Script/PythonScript.PythonScriptPluginSettings]";
const UE4_REMOTE_KEY = "bEnableRemoteExecution";

/** Checks whether a .uproject text enables the required UE4.27 plugins. */
function ue4PluginsEnabled(text: string): { python: boolean; utils: boolean } {
  try {
    const j = JSON.parse(text.replace(/^\uFEFF/, "")) as { Plugins?: Array<{ Name?: string; Enabled?: boolean }> };
    const list = Array.isArray(j.Plugins) ? j.Plugins : [];
    return {
      python: list.some((p) => p?.Name === "PythonScriptPlugin" && p.Enabled === true),
      utils: list.some((p) => p?.Name === "EditorScriptingUtilities" && p.Enabled === true),
    };
  } catch {
    return { python: false, utils: false };
  }
}

/** Checks whether an INI text has bEnableRemoteExecution=True under the Python section. */
function iniHasRemoteExec(text: string): boolean {
  const lines = text.split(/\r?\n/);
  let inSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (/^\[.*\]\s*$/.test(trimmed)) {
      inSection = trimmed === UE4_REMOTE_SECTION;
      continue;
    }
    if (inSection) {
            const m = /^([+-]?\w+)\s*=\s*(.+?)\s*$/.exec(trimmed);
            if (m && m[1] === UE4_REMOTE_KEY) return /^(true|1)$/i.test(m[2]!);
          }
  }
  return false;
}

/**
 * Runs the UE4.27 preflight check on a project folder.
 *
 * @param project - The folder that holds the `.uproject`.
 */
export async function checkUe4Preflight(project: string): Promise<Ue4Preflight> {
  const root = resolve(project);
  const uproject = (await readdir(root).catch(() => [])).find((f) => /\.uproject$/i.test(f));
  const plugins = uproject
    ? ue4PluginsEnabled(await readSmall(join(root, uproject)))
    : { python: false, utils: false };
  const iniPath = join(root, "Config", "DefaultEngine.ini");
  const remote = iniHasRemoteExec(await readSmall(iniPath));
  return {
    pythonPlugin: plugins.python,
    editorUtils: plugins.utils,
    remoteExec: remote,
    ok: plugins.python && plugins.utils && remote,
  };
}

/** Describes a UE4.27 preflight result in words. */
export function describeUe4Preflight(r: Ue4Preflight): string {
  if (r.ok) return "UE4.27 preflight passed: PythonScriptPlugin and EditorScriptingUtilities are enabled, and bEnableRemoteExecution=True is set.";
  const missing: string[] = [];
  if (!r.pythonPlugin) missing.push("PythonScriptPlugin not enabled in .uproject");
  if (!r.editorUtils) missing.push("EditorScriptingUtilities not enabled in .uproject");
  if (!r.remoteExec) missing.push(`${UE4_REMOTE_KEY}=True missing under ${UE4_REMOTE_SECTION} in DefaultEngine.ini`);
  return `UE4.27 preflight failed:\n${missing.map((m) => `- ${m}`).join("\n")}`;
}

/**
 * Patches a UE4.27 project to satisfy the preflight check. Writes a `.kesher-backup` beside each touched file
 * (only the first original is kept) and leaves every other INI section untouched.
 *
 * @param project - The folder that holds the `.uproject`.
 * @returns What changed, or "" when nothing had to.
 */
export async function patchUe4Preflight(project: string): Promise<string> {
  const root = resolve(project);
  const uprojectFile = (await readdir(root).catch(() => [])).find((f) => /\.uproject$/i.test(f));
  if (!uprojectFile) return "";
  const upPath = join(root, uprojectFile);
  const rawUp = await readFile(upPath, "utf8");
  const bom = rawUp.startsWith("\uFEFF");
  const textUp = bom ? rawUp.slice(1) : rawUp;
  const j = JSON.parse(textUp) as { Plugins?: Array<Record<string, unknown> & { Name?: string; Enabled?: boolean }> };
  const plugins = Array.isArray(j.Plugins) ? j.Plugins : [];
  let upChanged = false;
  for (const name of UE4_REQUIRED_PLUGINS) {
    const p = plugins.find((x) => x?.Name === name);
    if (!p) { plugins.push({ Name: name, Enabled: true }); upChanged = true; }
    else if (p.Enabled !== true) { p.Enabled = true; upChanged = true; }
  }
  if (upChanged) {
    if (!existsSync(`${upPath}.kesher-backup`)) await writeFile(`${upPath}.kesher-backup`, rawUp);
    j.Plugins = plugins;
    const out = `${JSON.stringify(j, null, "\t")}\n`;
    await writeFile(upPath, `${bom ? "\uFEFF" : ""}${textUp.includes("\r\n") ? out.replace(/\n/g, "\r\n") : out}`);
  }
  const iniPath = join(root, "Config", "DefaultEngine.ini");
  const rawIni = await readFile(iniPath, "utf8").catch(() => "");
  if (!iniHasRemoteExec(rawIni)) {
    if (rawIni && !existsSync(`${iniPath}.kesher-backup`)) await writeFile(`${iniPath}.kesher-backup`, rawIni);
    const patched = setIniKey(rawIni, UE4_REMOTE_SECTION, UE4_REMOTE_KEY, "True");
    await writeFile(iniPath, patched);
  }
  const r = await checkUe4Preflight(root);
  return r.ok ? `UE4.27 preflight patched in ${uprojectFile} and Config/DefaultEngine.ini (backups beside each).` : describeUe4Preflight(r);
}

const exists = (p: string): Promise<boolean> => stat(p).then(() => true, () => false);
const readSmall = async (p: string): Promise<string> => ((await stat(p).catch(() => undefined))?.size ?? Infinity) > MAX_FILE_BYTES ? "" : readFile(p, "utf8").catch(() => "");

/**
 * Checks a project folder.
 *
 * @param project - The folder that holds the `.uproject`.
 */
export async function checkUnrealProject(project: string): Promise<UnrealCheck> {
  const root = resolve(project);
  const result: UnrealCheck = { modules: 0, maps: 0, faults: [] };
  const uproject = (await readdir(root).catch(() => [])).find((f) => /\.uproject$/i.test(f));
  if (!uproject) return result;
  for (const name of uprojectModules(await readSmall(join(root, uproject)))) {
    result.modules++;
    if (!(await exists(join(root, "Source", name, `${name}.Build.cs`)))) result.faults.push({ kind: "module", from: uproject, what: name });
  }
  const content = join(root, "Content");
  const seen = new Set<string>();
  for (const ini of ["Config/DefaultEngine.ini", "Config/DefaultGame.ini"]) {
    for (const p of iniMapPaths(await readSmall(join(root, ...ini.split("/"))))) {
      if (seen.has(p)) continue;
      seen.add(p);
      result.maps++;
      const file = mapFile(content, p);
      if (!file || !(await exists(file))) result.faults.push({ kind: "map", from: ini, what: p });
    }
  }
  return result;
}

/** The check in words, short enough for the chat. */
export function describeUnrealCheck(c: UnrealCheck): string {
  const head = `Checked ${c.modules} module(s) and ${c.maps} map setting(s).`;
  if (!c.faults.length) return `${head} Nothing missing.`;
  const shown = c.faults.slice(0, MAX_REPORT).map((f) => `- ${f.from}: ${f.kind === "module" ? "module without Source/<name>/<name>.Build.cs" : "map without a .umap in Content"}: ${f.what}`);
  const more = c.faults.length > MAX_REPORT ? [`…and ${c.faults.length - MAX_REPORT} more`] : [];
  return [`${head} ${c.faults.length} fault(s):`, ...shown, ...more].join("\n");
}

/**
 * The `unreal_project_check` tool.
 *
 * @param project - The folder of the chosen Unreal project, when there is one.
 */
export function unrealProjectCheckTools(project: () => string | undefined): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "unreal_project_check",
        description: "Find what stops an Unreal project from building or opening, with the editor closed: modules in the .uproject without source, and startup/default/cook maps in the config that have no .umap in Content. Read only. Use before a build or after moving files.",
        inputSchema: { type: "object", properties: { project: { type: "string", description: "The folder with the .uproject; leave out to use the chosen project." } } },
      },
      run: async (input) => {
        const raw = typeof input.project === "string" && input.project.trim() ? input.project.trim() : project();
        const dir = raw?.replace(/[\\/][^\\/]*\.uproject$/i, "");
        if (!dir) return { output: "Give the project folder (the one with the .uproject), or choose an Unreal project first.", isError: true };
        if (!(await readdir(dir).catch(() => [] as string[])).some((f) => /\.uproject$/i.test(f))) return { output: "No .uproject in that folder.", isError: true };
        return { output: describeUnrealCheck(await checkUnrealProject(dir)) };
      },
    },
  ];
}
