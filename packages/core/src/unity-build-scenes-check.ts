/**
 * `unity_build_scenes_check` (Unity): is the build's scene list sane, read from the project's files with the editor
 * closed. `ProjectSettings/EditorBuildSettings.asset` (text YAML) lists the scenes that go into a build; a build made
 * from a list with a deleted scene stops with an error, a list with no enabled scene gives a player that opens nothing,
 * and a scene that exists in `Assets/` but is not listed is a classic "works in the editor, black screen on the phone".
 *
 * Reported: listed scenes whose file is missing, the same scene listed twice, disabled entries, whether any scene is
 * enabled, and scenes under `Assets/` that are not in the list (information only: many are tests or samples).
 *
 * Safety: read only; the settings file is read up to {@link MAX_BYTES}; at most {@link MAX_SCENES} scene files are
 * counted; symbolic links are not followed; listed paths that leave the project are reported as missing, never opened.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@kesher/agent";

/** The biggest settings file read. */
export const MAX_BYTES = 1024 * 1024;
/** The most scene files counted under `Assets/`. */
export const MAX_SCENES = 5000;
const MAX_REPORT = 15;

/** One entry of the build's scene list. */
export interface BuildScene {
  path: string;
  enabled: boolean;
}

/** What a check found. */
export interface BuildScenesCheck {
  /** The list in build order. */
  listed: BuildScene[];
  /** Listed scenes whose file does not exist. */
  missing: string[];
  /** Scenes listed more than once. */
  duplicates: string[];
  /** Scenes under Assets/ that the list does not have. */
  unlisted: string[];
  /** Whether the settings file exists at all. */
  hasSettings: boolean;
}

/**
 * The scene list of an `EditorBuildSettings.asset` text.
 *
 * @param text - The YAML. Entries look like `- enabled: 1` followed by `path: Assets/A.unity` and a `guid:` line.
 */
export function parseBuildScenes(text: string): BuildScene[] {
  const out: BuildScene[] = [];
  const block = /^\s{2}m_Scenes:\s*\n((?:\s{2}[-\s].*\n?)*)/m.exec(text)?.[1] ?? "";
  for (const entry of block.split(/^\s{2}- /m).slice(1)) {
    const path = /\bpath:\s*(.*)$/m.exec(entry)?.[1]?.trim();
    const enabled = /\benabled:\s*(\d)/.exec(entry)?.[1];
    if (path) out.push({ path: path.replace(/^["']|["']$/g, ""), enabled: enabled !== "0" });
  }
  return out;
}

/**
 * Checks a project's build scene list.
 *
 * @param project - The project folder (it must hold `ProjectSettings/` and `Assets/`).
 * @throws When it is not a Unity project.
 */
export async function checkBuildScenes(project: string): Promise<BuildScenesCheck> {
  const root = resolve(project);
  if (!(await stat(join(root, "ProjectSettings", "ProjectVersion.txt")).then(() => true, () => false))) throw new Error("That folder is not a Unity project (no ProjectSettings/ProjectVersion.txt).");
  const file = join(root, "ProjectSettings", "EditorBuildSettings.asset");
  const info = await stat(file).catch(() => undefined);
  if (info && info.size > MAX_BYTES) throw new Error("EditorBuildSettings.asset is too large to read.");
  const text = info ? await readFile(file, "utf8") : "";
  const listed = parseBuildScenes(text);
  const missing: string[] = [];
  const seen = new Set<string>();
  const duplicates: string[] = [];
  for (const s of listed) {
    const full = resolve(root, s.path);
    const back = relative(root, full);
    const inside = !back.startsWith("..") && !back.split(sep).includes("..");
    if (!inside || !(await stat(full).then((x) => x.isFile(), () => false))) missing.push(s.path);
    if (seen.has(s.path) && !duplicates.includes(s.path)) duplicates.push(s.path);
    seen.add(s.path);
  }
  const unlisted: string[] = [];
  let counted = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 20 || counted >= MAX_SCENES) return;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const p = join(dir, e.name);
      if (e.isDirectory()) {
        if (!e.name.startsWith(".") && !e.name.endsWith("~")) await walk(p, depth + 1);
      } else if (e.isFile() && e.name.endsWith(".unity")) {
        counted++;
        const rel = relative(root, p).split(sep).join("/");
        if (!seen.has(rel)) unlisted.push(rel);
      }
    }
  };
  await walk(join(root, "Assets"), 0);
  return { listed, missing, duplicates, unlisted: unlisted.sort(), hasSettings: !!info };
}

/** The check in words, short enough for the chat. */
export function describeBuildScenes(c: BuildScenesCheck): string {
  const on = c.listed.filter((s) => s.enabled).length;
  const lines = [c.hasSettings ? `The build lists ${c.listed.length} scene(s), ${on} enabled.` : "There is no EditorBuildSettings.asset yet: the build scene list is empty."];
  let problems = 0;
  if (!on) { lines.push("Problem: no scene is enabled, so a build would open nothing (add scenes in Build Profiles > Scene List)."); problems++; }
  const list = (title: string, items: string[]): void => {
    if (!items.length) return;
    problems++;
    lines.push(`${title} (${items.length}):`, ...items.slice(0, MAX_REPORT).map((i) => `- ${i}`));
    if (items.length > MAX_REPORT) lines.push(`…and ${items.length - MAX_REPORT} more`);
  };
  list("Problem: listed but the file is missing (the build stops with an error)", c.missing);
  list("Listed more than once", c.duplicates);
  const off = c.listed.filter((s) => !s.enabled).map((s) => s.path);
  list("Listed but switched off (left out of the build)", off);
  if (c.unlisted.length) lines.push(`Not in the build (${c.unlisted.length}; tests and samples are normal, a missing game level is not): ${c.unlisted.slice(0, MAX_REPORT).join(", ")}${c.unlisted.length > MAX_REPORT ? ", …" : ""}`);
  if (!problems && c.hasSettings) lines.push("No problems found in the list.");
  return lines.join("\n");
}

/**
 * The `unity_build_scenes_check` tool.
 *
 * @param project - The open project's folder, when there is one.
 * @param need - Throws when no project is connected.
 */
export function unityBuildScenesCheckTools(project: () => string | undefined, need: () => void): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "unity_build_scenes_check",
        description: "Check a Unity project's build scene list with Unity closed: listed scenes whose file is missing (the build would stop), no enabled scene, duplicates, switched-off entries, and scenes in Assets that are not in the build. Read only. Use before a build, especially a phone build.",
        inputSchema: { type: "object", properties: {} },
      },
      run: async () => {
        need();
        try {
          return { output: describeBuildScenes(await checkBuildScenes(project()!)) };
        } catch (e) {
          return { output: e instanceof Error ? e.message : "The check failed.", isError: true };
        }
      },
    },
  ];
}
