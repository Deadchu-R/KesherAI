// Folder export for the image editor: plan exporting several pictures (or layers) into one folder, one file per
// picture and preset. Pure logic, so it is tested without a browser; the editor draws the plan and writes the
// files. The preset shape is the one `export-presets.js` uses for its format (`png` / `jpg` / `webp`), plus a
// `scale` (the output size as a fraction of the picture) and a `suffix` (a word in the file name, e.g. "small").
// Nothing here touches the disk: `planFolderExport` only builds the list of file names and output sizes.

/** The formats a folder export writes. */
export const FOLDER_FORMATS = ["png", "jpg", "webp"];
/** Smallest scale a folder export keeps (a picture never shrinks below a tenth of itself). */
export const MIN_SCALE = 0.1;
/** Largest scale a folder export keeps (a picture never grows past four times itself). */
export const MAX_SCALE = 4;
/** Longest safe base name (without the suffix and extension) in one file. */
export const MAX_NAME_LENGTH = 60;

/** Windows reserves these names for devices; a file with one of them needs a suffix. */
const RESERVED = new Set(["CON", "PRN", "AUX", "NUL", ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`), ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`)]);

/**
 * A file name Windows accepts: letters (Hebrew included), digits, dash and underscore only; the characters
 * Windows refuses (`< > : " / \ | ? *` and control characters) become a dash, and leading or trailing dots
 * and spaces are dropped. A reserved device name gets a `-1` suffix, and an empty result becomes "picture".
 *
 * @param name - The wanted name (any text, with or without an extension).
 * @returns The safe base name (no extension), at most {@link MAX_NAME_LENGTH} characters.
 */
export function safeFileName(name) {
  const base = String(name ?? "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, MAX_NAME_LENGTH);
  if (!base) return "picture";
  return RESERVED.has(base.toUpperCase()) ? `${base}-1` : base;
}

/**
 * A safe suffix for a preset: letters (Hebrew included), digits, dash and underscore only, no leading or
 * trailing dash. An empty or all-punctuation suffix becomes "".
 *
 * @param suffix - The wanted suffix (any text).
 * @returns The clean suffix, or "" when there is nothing usable.
 */
export function cleanSuffix(suffix) {
  return String(suffix ?? "").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}

/**
 * Cleans one folder-export preset: a known format (default "png"), a scale within
 * {@link MIN_SCALE}..{@link MAX_SCALE} (default 1), and a clean suffix.
 *
 * @param preset - Anything: `{format, scale, suffix}`.
 * @returns The clean preset, or undefined when it is not an object.
 */
export function cleanFolderPreset(preset) {
  if (!preset || typeof preset !== "object") return undefined;
  const format = FOLDER_FORMATS.includes(preset.format) ? preset.format : "png";
  const scale = Number(preset.scale);
  const cleanScale = Number.isFinite(scale) && scale > 0 ? Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale)) : 1;
  return { format, scale: cleanScale, suffix: cleanSuffix(preset.suffix) };
}

/**
 * Cleans a list of folder-export presets, once each (by format, scale and suffix), in the order given.
 *
 * @param list - Anything (the page's or the model's input).
 * @returns The clean presets (an empty list when none is usable).
 */
export function cleanFolderPresets(list) {
  const seen = new Set(), out = [];
  for (const preset of Array.isArray(list) ? list : []) {
    const p = cleanFolderPreset(preset);
    if (!p) continue;
    const key = `${p.format}|${p.scale}|${p.suffix}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(p);
  }
  return out;
}

/**
 * The output size of one picture at a preset's scale, rounded to whole pixels and never below 1x1.
 *
 * @param width - The picture's width in pixels.
 * @param height - The picture's height in pixels.
 * @param scale - The preset's scale (see {@link cleanFolderPreset}).
 * @returns `{width, height}` of the output file.
 */
export function scaledSize(width, height, scale) {
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * Makes a file name unique against the names already used: the first use keeps the name, later ones get
 * `-2`, `-3`, ... before the extension.
 *
 * @param name - A file name with an extension (for example `holiday.png`).
 * @param used - The names already taken (a Set of file names).
 * @returns A name not in `used` (the Set is not changed).
 */
export function uniqueFileName(name, used) {
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  if (!used.has(name)) return name;
  for (let n = 2; ; n++) {
    const candidate = `${base}-${n}${ext}`;
    if (!used.has(candidate)) return candidate;
  }
}

/**
 * Plans a folder export: one output file per item and preset, in item order then preset order. Names are
 * safe (see {@link safeFileName}), carry the preset's suffix, and are made unique with `-2`, `-3`, ...
 * Items without a positive size and unusable presets are skipped.
 *
 * @param items - The pictures or layers: `{name, width, height}` (anything else is skipped).
 * @param presets - The export presets: `{format, scale, suffix}` (see {@link cleanFolderPresets}).
 * @returns The plan: `{name, format, width, height}` for each output file, in order.
 */
export function planFolderExport(items, presets) {
  const clean = cleanFolderPresets(presets);
  const used = new Set(), plan = [];
  for (const item of Array.isArray(items) ? items : []) {
    if (!item || typeof item !== "object") continue;
    const width = Number(item.width), height = Number(item.height);
    if (!(width > 0 && height > 0)) continue;
    const base = safeFileName(item.name);
    for (const preset of clean) {
      const size = scaledSize(width, height, preset.scale);
      const stem = preset.suffix ? `${base}-${preset.suffix}` : base;
      const name = uniqueFileName(`${stem}.${preset.format}`, used);
      used.add(name);
      plan.push({ name, format: preset.format, width: size.width, height: size.height });
    }
  }
  return plan;
}

/**
 * A short summary of a folder-export plan: how many files, and how many per format.
 *
 * @param plan - The plan from {@link planFolderExport} (or any list of `{format}` entries).
 * @returns `{count, formats}` where `formats` counts each of `png`, `jpg` and `webp` (0 when absent).
 */
export function summarizeFolderExport(plan) {
  const formats = { png: 0, jpg: 0, webp: 0 };
  for (const entry of Array.isArray(plan) ? plan : []) {
    if (entry && FOLDER_FORMATS.includes(entry.format)) formats[entry.format] += 1;
  }
  return { count: Array.isArray(plan) ? plan.length : 0, formats };
}
