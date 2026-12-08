/**
 * `godot_project_check` (Godot): finds broken `res://` links in a Godot 4 project from its text files, with the editor
 * closed. Godot saves scenes (`.tscn`) and resources (`.tres`) as text, and `project.godot` names the main scene and the
 * autoloads; a file that was moved or deleted outside the editor leaves a link that fails only at run time. This lists
 * those links (which file points at which missing path) so the model can fix them before a run.
 *
 * Only `ext_resource path="res://..."` lines and the `project.godot` entries are read (nothing else is guessed), `.godot/`
 * (the editor's cache) and `addons/` are skipped, and every path is kept inside the project folder.
 *
 * Safety: read only; at most {@link MAX_FILES} files of at most {@link MAX_FILE_BYTES} each are read.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@kesher/agent";

/** The most scene/resource files read in one check. */
export const MAX_FILES = 2000;
/** The biggest text file read; larger ones are counted as skipped. */
export const MAX_FILE_BYTES = 4 * 1024 * 1024;
const MAX_REPORT = 40;

/** One link that leads nowhere. */
export interface BrokenRef {
  /** The file that holds the link (project-relative, `/`). */
  from: string;
  /** The `res://` path it points at. */
  to: string;
}

/** What a check found. */
export interface GodotCheck {
  scanned: number;
  skipped: number;
  broken: BrokenRef[];
  /** True when more than {@link MAX_FILES} files exist and the rest were not read. */
  truncated: boolean;
}

/** The `res://` paths a `.tscn`/`.tres` file loads (`[ext_resource ... path="res://..."]`), without duplicates. */
export function extResourcePaths(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(/^\[ext_resource\b[^\]\n]*\bpath="(res:\/\/[^"\n]+)"/gm)) out.add(m[1]!);
  return [...out];
}

/** The `res://` paths `project.godot` depends on: the main scene and each autoload (a leading `*` marks a singleton). */
export function projectPaths(text: string): string[] {
  const out = new Set<string>();
  const main = /^run\/main_scene="(res:\/\/[^"\n]+)"/m.exec(text);
  if (main) out.add(main[1]!);
  const section = /^\[autoload\]\s*\n([\s\S]*?)(?=^\[|$(?![\s\S]))/m.exec(text)?.[1] ?? "";
  for (const m of section.matchAll(/^[\w.-]+="\*?(res:\/\/[^"\n]+)"/gm)) out.add(m[1]!);
  return [...out];
}

/** The real file of a `res://` path inside the project, or undefined when it would leave the folder. */
function resFile(root: string, res: string): string | undefined {
  const parts = res.slice("res://".length).split("/");
  if (parts.includes("..")) return undefined;
  const full = resolve(root, ...parts);
  const back = relative(root, full);
  return back.startsWith("..") || back.split(sep).includes("..") ? undefined : full;
}

/** Whether a file or folder exists. */
const exists = (p: string): Promise<boolean> => stat(p).then(() => true, () => false);

/**
 * Checks a project folder.
 *
 * @param project - The folder that holds `project.godot`.
 */
export async function checkGodotProject(project: string): Promise<GodotCheck> {
  const root = resolve(project);
  const result: GodotCheck = { scanned: 0, skipped: 0, broken: [], truncated: false };
  const seen = new Set<string>();
  const test = async (from: string, to: string): Promise<void> => {
    const key = `${from}\n${to}`;
    if (seen.has(key)) return;
    seen.add(key);
    const file = resFile(root, to);
    if (!file || !(await exists(file))) result.broken.push({ from, to });
  };
  // project.godot is held to the same size cap as every other file (security scan after 0.6.608: it had none).
  const projectFile = join(root, "project.godot");
  if ((await stat(projectFile)).size > MAX_FILE_BYTES) throw new Error("project.godot is too large to read.");
  const projectText = await readFile(projectFile, "utf8");
  for (const p of projectPaths(projectText)) await test("project.godot", p);
  const files: string[] = [];
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 12) return;
    for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) {
        if (e.name === ".godot" || e.name === "addons" || e.name.startsWith(".")) continue;
        await walk(join(dir, e.name), depth + 1);
      } else if (e.isFile() && /\.(tscn|tres)$/i.test(e.name)) {
        if (files.length >= MAX_FILES) { result.truncated = true; return; }
        files.push(join(dir, e.name));
      }
    }
  };
  await walk(root, 0);
  for (const f of files.sort()) {
    const rel = relative(root, f).split(sep).join("/");
    const info = await stat(f);
    if (info.size > MAX_FILE_BYTES) { result.skipped++; continue; }
    result.scanned++;
    for (const to of extResourcePaths(await readFile(f, "utf8"))) await test(rel, to);
  }
  return result;
}

/** The check in words, short enough for the chat. */
export function describeGodotCheck(c: GodotCheck): string {
  const head = `Checked ${c.scanned} scene/resource file(s)${c.skipped ? `, ${c.skipped} too big to read` : ""}${c.truncated ? `, stopped at ${MAX_FILES} files` : ""}.`;
  if (!c.broken.length) return `${head} No broken res:// links.`;
  const shown = c.broken.slice(0, MAX_REPORT).map((b) => `- ${b.from} -> ${b.to}`);
  const more = c.broken.length > MAX_REPORT ? [`…and ${c.broken.length - MAX_REPORT} more`] : [];
  return [`${head} ${c.broken.length} broken link(s):`, ...shown, ...more].join("\n");
}

/**
 * The `godot_project_check` tool.
 *
 * @param project - The folder of the connected editor's project, when there is one.
 */
export function godotProjectCheckTools(project: () => string | undefined): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "godot_project_check",
        description: "Find broken res:// links in a Godot 4 project with the editor closed: the main scene, autoloads and every ext_resource in .tscn/.tres files that points at a missing file. Read only. Use after moving or deleting files, before a run.",
        inputSchema: { type: "object", properties: { project: { type: "string", description: "The folder with project.godot; leave out to use the connected editor's project." } } },
      },
      run: async (input) => {
        const dir = (typeof input.project === "string" && input.project.trim() ? input.project.trim() : project())?.replace(/[\\/]project\.godot$/i, "");
        if (!dir) return { output: "Give the project folder (the one with project.godot), or connect a Godot project first.", isError: true };
        if (!(await exists(join(dir, "project.godot")))) return { output: "No project.godot in that folder.", isError: true };
        return { output: describeGodotCheck(await checkGodotProject(dir)) };
      },
    },
  ];
}
