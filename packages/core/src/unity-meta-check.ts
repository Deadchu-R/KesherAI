/**
 * `unity_meta_check` (Unity): the `.meta` housekeeping Unity does silently and version control gets wrong, found from the
 * folder with the editor closed. Every file and folder under `Assets/` (and in embedded packages under `Packages/`) has a
 * `.meta` file that holds its GUID, and everything that points at the asset points at that GUID. Three things break it:
 * - an asset **without** a `.meta` (a file added outside the editor, or a `.meta` left out of a commit): Unity invents a
 *   new GUID on the next import, so every scene and prefab that used the old one loses it;
 * - a `.meta` **without** its asset (the asset was deleted or moved on its own): a leftover that Unity deletes with a
 *   warning, and a sign that something still points at the old place;
 * - **two** `.meta` files with the same GUID (a copied folder, a merge): Unity keeps one and the other asset is lost.
 *
 * Unity ignores names that start with `.`, end with `~` or `.tmp`, or are `cvs`; the same names are ignored here.
 *
 * Safety: read only; at most {@link MAX_ENTRIES} entries are walked and the first {@link META_HEAD} bytes of each `.meta`
 * are read; symbolic links are not followed; the walk stays inside the project folder.
 */
import { open, readdir, stat } from "node:fs/promises";
import { join, relative, resolve, sep } from "node:path";
import type { AgentTool } from "@kesher/agent";
import { metaGuid } from "./unity-project-check.js";

/** The most files and folders walked. */
export const MAX_ENTRIES = 200_000;
/** How much of a `.meta` file is read to find its GUID (it is in the first lines). */
const META_HEAD = 512;
const MAX_REPORT = 15;

/** What a check found. */
export interface MetaCheck {
  /** Files and folders looked at. */
  scanned: number;
  /** Assets with no `.meta` (project-relative, `/`). */
  noMeta: string[];
  /** `.meta` files whose asset is gone. */
  orphans: string[];
  /** GUIDs held by more than one `.meta`, with the files. */
  duplicates: Array<{ guid: string; files: string[] }>;
  /** True when {@link MAX_ENTRIES} was reached. */
  truncated: boolean;
}

/** Whether Unity ignores a file or folder name (no `.meta` is made for it). */
export function unityIgnores(name: string): boolean {
  const n = name.toLowerCase();
  return n.startsWith(".") || n.endsWith("~") || n.endsWith(".tmp") || n === "cvs";
}

/** The GUID of a `.meta` file, read from its first bytes. */
async function readGuid(file: string): Promise<string | undefined> {
  try {
    const fh = await open(file, "r");
    try {
      const buf = Buffer.alloc(META_HEAD);
      const { bytesRead } = await fh.read(buf, 0, META_HEAD, 0);
      return metaGuid(buf.toString("utf8", 0, bytesRead));
    } finally {
      await fh.close();
    }
  } catch {
    return undefined;
  }
}

/**
 * Checks a Unity project's `.meta` files.
 *
 * @param project - The project folder (it must hold `Assets/`).
 * @throws When there is no `Assets/` folder.
 */
export async function checkMetaFiles(project: string): Promise<MetaCheck> {
  const root = resolve(project);
  if (!(await stat(join(root, "Assets")).then((s) => s.isDirectory(), () => false))) throw new Error("No Assets folder: that is not a Unity project.");
  const out: MetaCheck = { scanned: 0, noMeta: [], orphans: [], duplicates: [], truncated: false };
  const guids = new Map<string, string[]>();
  const rel = (p: string): string => relative(root, p).split(sep).join("/");
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 30 || out.truncated) return;
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    // Only real files and folders count; a link is neither followed nor expected to have a .meta.
    const names = new Set(entries.filter((e) => e.isFile() || e.isDirectory()).map((e) => e.name));
    for (const e of entries) {
      if (!e.isFile() && !e.isDirectory()) continue;
      if (out.scanned >= MAX_ENTRIES) { out.truncated = true; return; }
      out.scanned++;
      const path = join(dir, e.name);
      if (e.name.endsWith(".meta")) {
        const owner = e.name.slice(0, -5);
        if (!e.isFile()) continue;
        if (!names.has(owner) && !unityIgnores(owner)) out.orphans.push(rel(path));
        const g = await readGuid(path);
        if (g) guids.set(g, [...(guids.get(g) ?? []), rel(path)]);
        continue;
      }
      if (unityIgnores(e.name)) continue;
      if (!names.has(`${e.name}.meta`)) out.noMeta.push(rel(path));
      if (e.isDirectory()) await walk(path, depth + 1);
    }
  };
  await walk(join(root, "Assets"), 0);
  // Embedded packages: each folder under Packages/ is a package whose contents need .meta files (its own root does not).
  for (const e of await readdir(join(root, "Packages"), { withFileTypes: true }).catch(() => [])) {
    if (e.isDirectory() && !unityIgnores(e.name)) await walk(join(root, "Packages", e.name), 1);
  }
  for (const [guid, files] of guids) if (files.length > 1) out.duplicates.push({ guid, files: files.sort() });
  out.noMeta.sort();
  out.orphans.sort();
  out.duplicates.sort((a, b) => a.guid.localeCompare(b.guid));
  return out;
}

/** The check in words, short enough for the chat. */
export function describeMetaCheck(c: MetaCheck): string {
  const head = `Looked at ${c.scanned} file(s) and folder(s)${c.truncated ? `, stopped at ${MAX_ENTRIES}` : ""}.`;
  if (!c.noMeta.length && !c.orphans.length && !c.duplicates.length) return `${head} Every asset has its .meta, no .meta is left over, and no GUID is used twice.`;
  const list = (title: string, items: string[]): string[] => (items.length ? [`${title} (${items.length}):`, ...items.slice(0, MAX_REPORT).map((i) => `- ${i}`), ...(items.length > MAX_REPORT ? [`…and ${items.length - MAX_REPORT} more`] : [])] : []);
  return [
    head,
    ...list("No .meta (Unity will invent a new GUID on import, so scenes lose the asset; add the .meta to version control or let the editor make it before anything uses the file)", c.noMeta),
    ...list("Left-over .meta (its asset is gone)", c.orphans),
    ...list("Same GUID in two .meta files (Unity keeps one; change the GUID of the copy)", c.duplicates.map((d) => `${d.guid}: ${d.files.join(", ")}`)),
  ].join("\n");
}

/**
 * The `unity_meta_check` tool.
 *
 * @param project - The open project's folder, when there is one.
 * @param need - Throws when no project is connected.
 */
export function unityMetaCheckTools(project: () => string | undefined, need: () => void): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "unity_meta_check",
        description: "Check a Unity project's .meta files with Unity closed: assets with no .meta (Unity would invent a new GUID and scenes lose them), left-over .meta files whose asset is gone, and GUIDs used by two .meta files (copied folders, bad merges). Read only. Use before committing or after moving files outside the editor.",
        inputSchema: { type: "object", properties: {} },
      },
      run: async () => {
        need();
        try {
          return { output: describeMetaCheck(await checkMetaFiles(project()!)) };
        } catch (e) {
          return { output: e instanceof Error ? e.message : "The check failed.", isError: true };
        }
      },
    },
  ];
}
