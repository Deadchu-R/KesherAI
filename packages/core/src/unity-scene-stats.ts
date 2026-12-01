import { createReadStream, existsSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { join, relative, sep } from "node:path";

/**
 * A Unity scene's contents, counted by reading its file (no Unity): how full it is before loading it.
 *
 * A `.unity` file is Unity's own YAML: a `%YAML 1.1` header, then one document per object, each opened by
 * `--- !u!<classId> &<fileId>[ stripped]`. Counting those headers is enough for the totals, and the `m_Script` of a
 * MonoBehaviour (class 114) is the only field that needs looking inside a document: its guid names a `.cs` file,
 * which is found through that file's `.meta`.
 *
 * Documents marked `stripped` have no contents of their own (they stand for an object that lives in a prefab and
 * was expanded into this scene), so they are not counted: a scene made only of placed prefabs reports prefabs and
 * no objects, and the placed prefab's own parts are counted in its `.prefab`.
 */
export interface UnitySceneStats {
  /** GameObjects (class 1) written in this scene. */
  gameObjects: number;
  /** Placed prefabs (class 1001, PrefabInstance). */
  prefabs: number;
  /** Script components (class 114, MonoBehaviour). */
  scripts: number;
  /** Lights (class 108). */
  lights: number;
  /** Cameras (class 20). */
  cameras: number;
  /** Renderers: mesh renderers (class 23) and skinned mesh renderers (class 137). */
  renderers: number;
  /** Terrains (class 218). */
  terrains: number;
  /** Every non-stripped document counted (past {@link MAX_OBJECTS} it stops). */
  documents: number;
  /** The scripts this scene uses, as project-relative paths, sorted and unique (at most {@link MAX_SCRIPT_PATHS}). */
  scriptPaths: string[];
  /** Script guids the project's .meta files did not name (a package that is not downloaded, a removed script). */
  unresolvedScripts: number;
  /** True when the scene passed {@link MAX_OBJECTS} and the counts stopped there. */
  truncated: boolean;
  /** True when the scene holds nothing beyond one camera and one light (a scene never really built). */
  empty: boolean;
}

/** The numeric class ids counted → the count's field. */
type Counter = "gameObjects" | "prefabs" | "scripts" | "lights" | "cameras" | "renderers" | "terrains";

/** The class ids counted, by name. */
const CLASSES: Record<string, Counter> = {
  "1": "gameObjects",
  "1001": "prefabs",
  "114": "scripts",
  "108": "lights",
  "20": "cameras",
  "23": "renderers",
  "137": "renderers",
  "218": "terrains",
};

/** Past this many documents the counts stop (a 100+ MB scene is read once, not forever). */
export const MAX_OBJECTS = 200_000;

/** How many resolved script paths a scene reports. */
const MAX_SCRIPT_PATHS = 200;

/** How many .meta files one project's guid index may hold. */
export const MAX_META_FILES = 50_000;

/** How many .meta files are looked at per second of budget, and how long a whole index may take. */
const INDEX_BUDGET_MS = 8000;

/** How many scenes one request may count (each is streamed from disk). */
export const MAX_STATS_SCENES = 200;

/** A project's guid → file index, remembered between requests (keyed by the project folder). */
const indexes = new Map<string, { map: Map<string, string>; partial: boolean; at: number }>();

/** What a scene's counts were, for the cache keyed by the file's path, mtime and size. */
const counted = new Map<string, UnitySceneStats>();

/** The head of a .meta file is enough: its guid is one of its first lines. */
const META_HEAD = 1024;

/** A guid is 32 hex digits. */
const GUID = /^guid:\s*([0-9a-f]{32})\s*$/m;

/**
 * Drops the remembered indexes and counts (used by tests, and after a project's files changed on disk).
 *
 * @param dir - Only this project's entries; without it, everything.
 */
export function clearUnitySceneStats(dir?: string): void {
  if (!dir) { indexes.clear(); counted.clear(); return; }
  for (const k of [...indexes.keys()]) if (k.startsWith(`${dir}${sep}`) || k === dir) indexes.delete(k);
  for (const k of [...counted.keys()]) if (k.startsWith(`${dir}${sep}`)) counted.delete(k);
}

/**
 * A project's guid → file paths index, built once per project and kept: every `.meta` file under Assets/, Packages/
 * and Library/PackageCache carries its asset's guid, which is what a scene's `m_Script` refers to.
 *
 * The walk is read-only, stops at {@link MAX_META_FILES} files or after a time budget (then `partial` is true), and
 * follows no folder links, so it can never loop or leave the project.
 *
 * @param dir - The project's folder.
 * @param budgetMs - The time allowed for the whole walk (the cache ignores this).
 * @returns The index (guid → path relative to the project, with `/`), and whether it stopped early.
 */
export async function unityScriptIndex(dir: string, budgetMs = INDEX_BUDGET_MS): Promise<{ map: Map<string, string>; partial: boolean }> {
  const hit = indexes.get(dir);
  if (hit && hit.at > Date.now() - 5 * 60_000) return hit;
  const until = Date.now() + budgetMs;
  const map = new Map<string, string>();
  let partial = false;
  let files = 0;
  let folders = 0;
  /** Reads one folder's .meta files and goes into its sub-folders. */
  const walk = async (d: string, depth: number): Promise<void> => {
    if (depth > 14 || files >= MAX_META_FILES || ++folders > MAX_META_FILES) { partial = true; return; }
    if (Date.now() > until) { partial = true; return; }
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (e.name.startsWith(".") || e.name.endsWith("~")) continue;
      if (files >= MAX_META_FILES || Date.now() > until) { partial = true; return; }
      const p = join(d, e.name);
      if (e.isDirectory()) { await walk(p, depth + 1); continue; }
      if (!e.isFile() || !e.name.endsWith(".meta")) continue;
      files++;
      const head = await open(p, "r").then(async (fh) => {
        const b = Buffer.alloc(META_HEAD);
        const { bytesRead } = await fh.read(b, 0, META_HEAD, 0).catch(() => ({ bytesRead: 0 }));
        await fh.close().catch(() => undefined);
        return b.subarray(0, bytesRead).toString("utf8");
      }).catch(() => "");
      const g = GUID.exec(head)?.[1];
      if (g && !map.has(g)) map.set(g, relative(dir, p).slice(0, -5).split(sep).join("/"));
    }
  };
  for (const root of ["Assets", "Packages", join("Library", "PackageCache")]) if (existsSync(join(dir, root))) await walk(join(dir, root), 0);
  const entry = { map, partial, at: Date.now() };
  if (indexes.size > 8) indexes.delete(indexes.keys().next().value!);
  indexes.set(dir, entry);
  return entry;
}

/**
 * Counts one scene's objects by streaming its file line by line (a scene can be 100+ MB, so it is never held whole).
 *
 * Reads only what it needs: a document's header line decides the count, and only inside a MonoBehaviour (114) is the
 * `m_Script` guid looked for. Stops after {@link MAX_OBJECTS} documents and closes the stream.
 *
 * @param file - The .unity file (read-only; nothing is written to the project).
 * @param project - The project folder, to resolve script guids through its .meta files.
 * @param index - The project's guid index (from {@link unityScriptIndex}); omitted means not to resolve paths.
 * @returns The counts. A missing file gives an all-zero result.
 */
export async function readUnitySceneStats(file: string, project: string, index?: Map<string, string>): Promise<UnitySceneStats> {
  const s: UnitySceneStats = {
    gameObjects: 0, prefabs: 0, scripts: 0, lights: 0, cameras: 0, renderers: 0, terrains: 0,
    documents: 0, scriptPaths: [], unresolvedScripts: 0, truncated: false, empty: false,
  };
  const guids = new Set<string>();
  let cls = "";
  let stripped = false;
  const lines = createInterface({ input: createReadStream(file, { encoding: "utf8", highWaterMark: 1 << 20 }), crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (line.startsWith("--- !u!")) {
        if (s.documents >= MAX_OBJECTS) { s.truncated = true; lines.close(); break; }
        const h = /^--- !u!(\d+) &-?\d+( stripped)?/.exec(line);
        cls = h?.[1] ?? "";
        stripped = !!h?.[2];
        if (stripped) continue; // a stripped document is a prefab's object expanded here: its contents live in the .prefab
        s.documents++;
        const key = CLASSES[cls];
        if (key) s[key]++;
        continue;
      }
      // Only inside a MonoBehaviour: its script's guid, the one line that names the .cs file.
      if (cls === "114" && !stripped) {
        const g = /^  m_Script: \{[^}]*guid: ([0-9a-f]{32})/.exec(line)?.[1];
        if (g) { cls = ""; guids.add(g); }
      }
    }
  } catch {
    // An unreadable file (moved, permission) counts as nothing rather than failing the whole scene list.
  } finally {
    lines.close();
  }
  if (guids.size && index) {
    for (const g of guids) { const p = index.get(g); if (p) s.scriptPaths.push(p); else s.unresolvedScripts++; }
    s.scriptPaths = [...new Set(s.scriptPaths)].sort().slice(0, MAX_SCRIPT_PATHS);
  } else if (guids.size) {
    s.unresolvedScripts = guids.size;
  }
  // "Empty": every object in it is one camera and one light (the scene Unity starts with, never built on).
  s.empty = s.cameras <= 1 && s.lights <= 1 && s.prefabs === 0 && s.scripts === 0 && s.renderers === 0 &&
    s.terrains === 0 && s.gameObjects <= s.cameras + s.lights;
  return s;
}

/**
 * Counts a scene, through a cache keyed by the file's path, mtime and size (so the same list asked twice does not
 * read the scenes again, and an edited scene is counted again).
 *
 * @param file - The project folder's scene file.
 * @param project - The project folder (for script guids).
 * @returns The counts, or undefined when the file cannot be read.
 */
export async function sceneStats(file: string, project: string): Promise<UnitySceneStats | undefined> {
  const st = await stat(file).catch(() => undefined);
  if (!st?.isFile()) return undefined;
  const key = `${file}\0${st.mtimeMs}\0${st.size}`;
  const hit = counted.get(key);
  if (hit) return hit;
  const { map } = await unityScriptIndex(project);
  const out = await readUnitySceneStats(file, project, map);
  if (counted.size > 300) counted.clear();
  counted.set(key, out);
  return out;
}

/**
 * The label a scene's counts are shown with (the part after the file size): "ריק" when the scene is empty, otherwise
 * the numbers that tell two scenes apart.
 *
 * @param s - The counts (undefined when the scene was not counted).
 * @param t - The text function: `t(" Hebrew ", " English ")`.
 * @returns The short label, or "" when there is nothing to show.
 */
export function sceneStatsLabel(s: UnitySceneStats | undefined, t: (he: string, en: string) => string): string {
  if (!s) return "";
  if (s.empty) return t("ריק", "empty");
  const parts: string[] = [`${s.gameObjects} ${t("אובייקטים", "obj")}`];
  if (s.prefabs) parts.push(`${s.prefabs} ${t("פרפים", "prefab")}`);
  if (s.scripts) parts.push(`${s.scripts} ${t("סקריפטים", "scripts")}`);
  if (s.lights) parts.push(`${s.lights} ${t("אורות", "lights")}`);
  if (s.cameras) parts.push(`${s.cameras} ${t("מצלמות", "cameras")}`);
  if (s.terrains) parts.push(`${s.terrains} ${t("террейן", "terrain")}`);
  return `${parts.join(" · ")}${s.truncated ? ` ${t("+", "+")}` : ""}`;
}
