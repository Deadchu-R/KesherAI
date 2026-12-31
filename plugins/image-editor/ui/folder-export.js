// Exporting each top-level folder as its own picture (Photoshop's "Export > Export As" per folder, Affinity's
// "Export each layer"): pure planning, no page access, tested on its own (packages/core/src/image-folder-export.test.ts).
//
// The editor draws with the layer ids in `layers` (bottom first, nested folders included) and packs the files with
// `makeZip` from export-presets.js; this file only decides which folders get a picture, in what order, under what
// safe file name, and what is skipped and why. A folder is skipped when it is hidden (its own `visible` is false, or
// a folder above it is hidden) or when nothing visible is left inside it. A layer is skipped when it is hidden
// itself, or when a folder above it is hidden; a hidden layer never hides its neighbours.

import { membersOf, pathOf } from "./layer-groups.js";

/** The most pictures one export writes (a folder per picture, so a cap keeps a stray file from making hundreds). */
export const MAX_FOLDER_EXPORTS = 64;

/** The longest file name kept, extension included. */
const NAME_MAX = 80;

/** Windows reserved device names: a file with one of these stems cannot be created on Windows. */
const RESERVED = new Set(["CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9"]);

/**
 * A safe file name for one folder: letters (Hebrew included), digits, dash and underscore only; no path separators
 * or characters Windows refuses, no trailing dot or space, no reserved Windows name, and never empty.
 *
 * @param name - The folder's name (any text).
 * @returns The base name (no extension), at most {@link NAME_MAX} characters.
 */
export function folderFileBase(name) {
  const clean = String(name ?? "").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, NAME_MAX).replace(/-+$/g, "");
  if (!clean) return "folder";
  return RESERVED.has(clean.toUpperCase()) ? `${clean}-1` : clean;
}

/**
 * Plans one picture per top-level folder.
 *
 * @param layers - The stack, bottom first (each layer carries `id`, `visible` and `gid`).
 * @param groups - The folders (each carries `id`, `name`, `visible` and `parent`).
 * @param options - `{format}`: "png" (default), "jpg" or "webp"; anything else falls back to "png".
 * @returns One entry per top-level folder, in the order the folders stand in the stack (bottom first):
 *   `{gid, name, file, layers, skipped}` — `file` is the unique file name (extension included), `layers` the layer
 *   ids to draw, bottom first, nested folders included; `skipped` is `"hidden"` or `"empty"` when the folder gets
 *   no picture, and `layers` is then empty. A folder with no visible layer inside is `"empty"`; a hidden folder
 *   is `"hidden"` even when it is also empty. At most {@link MAX_FOLDER_EXPORTS} entries.
 */
export function planFolderExport(layers, groups, options = {}) {
  const format = options?.format === "jpg" || options?.format === "webp" ? options.format : "png";
  const byId = new Map(groups.map((g) => [g.id, g]));
  const tops = groups.filter((g) => g.parent === undefined || !byId.has(g.parent));
  const used = new Set();
  const out = [];
  for (const g of tops) {
    if (out.length >= MAX_FOLDER_EXPORTS) break;
    const hidden = pathOf(groups, g.id).some((id) => byId.get(id)?.visible === false);
    const ids = hidden ? [] : membersOf(layers, g.id, groups)
      .filter((i) => layers[i]?.visible !== false && pathOf(groups, layers[i].gid).every((id) => byId.get(id)?.visible !== false))
      .map((i) => layers[i].id);
    const skipped = hidden ? "hidden" : ids.length ? undefined : "empty";
    let base = folderFileBase(g.name);
    let file = `${base}.${format}`;
    for (let n = 2; used.has(file); n++) {
      file = `${base}-${n}.${format}`;
      if (file.length > NAME_MAX + 1) file = `${base.slice(0, NAME_MAX - 2 - String(n).length)}-${n}.${format}`;
    }
    used.add(file);
    out.push({ gid: g.id, name: g.name, file, layers: ids, ...(skipped ? { skipped } : {}) });
  }
  return out;
}
