// Export presets for the image editor (Photoshop's Export As and Save for Web sizes, Affinity's Export persona presets,
// Canva's "Resize"): one tap writes the picture at the sizes social networks, the web and app stores ask for. Pure logic, so
// it is tested without a browser; the editor draws with `planExport`'s rectangles on a canvas and packs the files with
// `makeZip` (a plain store-only ZIP, no library, one download instead of ten), and the `export_image` chat tool resizes
// with the very same plans.

import { pathOf, plan as planGroups } from "./layer-groups.js";

/**
 * The presets. `fit`: "cover" fills the size and cuts the overflow from the middle; "contain" shows the whole picture and
 * leaves the rest empty (transparent for PNG and WebP, the background colour for JPEG); "max" keeps the proportions with the
 * longest side at most `w` and never enlarges.
 */
export const PRESETS = [
  { id: "web-1600", he: "אתר, 1600 פיקסלים", en: "Web, 1600 px", w: 1600, h: 1600, fit: "max", format: "jpg", quality: 85 },
  { id: "web-800", he: "אתר קטן, 800 פיקסלים (WebP)", en: "Small web, 800 px (WebP)", w: 800, h: 800, fit: "max", format: "webp", quality: 80 },
  { id: "square-1080", he: "ריבוע לרשתות, 1080", en: "Square post, 1080", w: 1080, h: 1080, fit: "cover", format: "jpg", quality: 90 },
  { id: "portrait-1080x1350", he: "פוסט לאורך, 1080x1350", en: "Portrait post, 1080x1350", w: 1080, h: 1350, fit: "cover", format: "jpg", quality: 90 },
  { id: "story-1080x1920", he: "סטורי / ריל, 1080x1920", en: "Story / Reel, 1080x1920", w: 1080, h: 1920, fit: "cover", format: "jpg", quality: 90 },
  { id: "hd-1920x1080", he: "מסך רחב, 1920x1080", en: "Widescreen, 1920x1080", w: 1920, h: 1080, fit: "cover", format: "jpg", quality: 88 },
  { id: "thumb-1280x720", he: "תמונה ממוזערת לסרטון, 1280x720", en: "Video thumbnail, 1280x720", w: 1280, h: 720, fit: "cover", format: "jpg", quality: 88 },
  { id: "share-1200x630", he: "תצוגת שיתוף (קישור), 1200x630", en: "Link preview, 1200x630", w: 1200, h: 630, fit: "cover", format: "jpg", quality: 88 },
  { id: "icon-512", he: "אייקון, 512", en: "Icon, 512", w: 512, h: 512, fit: "contain", format: "png", quality: 100 },
  { id: "icon-192", he: "אייקון קטן, 192", en: "Small icon, 192", w: 192, h: 192, fit: "contain", format: "png", quality: 100 },
  { id: "favicon-64", he: "אייקון דפדפן, 64", en: "Favicon, 64", w: 64, h: 64, fit: "contain", format: "png", quality: 100 },
  { id: "full-png", he: "מלא (PNG)", en: "Full size (PNG)", w: 8192, h: 8192, fit: "max", format: "png", quality: 100 },
];

/** Most presets one export writes. */
export const MAX_PRESETS = 12;
const MIME = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

/** @param id - A preset id. @returns The preset, or undefined. */
export const presetById = (id) => PRESETS.find((p) => p.id === id);
/** @param format - "png", "jpg" or "webp". @returns Its MIME type. */
export const mimeOf = (format) => MIME[format] ?? "image/png";

/**
 * Keeps only known preset ids, once each, in the order of the list.
 *
 * @param ids - Anything (the model's or the page's input).
 * @returns The clean ids (at most {@link MAX_PRESETS}).
 */
export function cleanPresetIds(ids) {
  const want = new Set(Array.isArray(ids) ? ids.map(String) : []);
  return PRESETS.filter((p) => want.has(p.id)).map((p) => p.id).slice(0, MAX_PRESETS);
}

/**
 * A preset with its own quality (the number next to each size in the export dialog). PNG has no quality and a number that is
 * not a number leaves the preset as it is; the rest is rounded and kept within 1-100.
 *
 * @param preset - A preset of {@link PRESETS} or a custom one.
 * @param quality - The wanted quality (anything).
 * @returns The preset (a copy when the quality changed).
 */
export function withQuality(preset, quality) {
  const q = Math.round(Number(quality));
  if (!preset || preset.format === "png" || quality === "" || quality === null || quality === undefined || !Number.isFinite(q)) return preset;
  const quality100 = Math.min(100, Math.max(1, q));
  return quality100 === preset.quality ? preset : { ...preset, quality: quality100 };
}

/** Most custom sizes one export takes (they count against {@link MAX_PRESETS}). */
export const MAX_CUSTOM = 4;
/** Largest side of a custom size (same as the "full size" preset). */
export const MAX_CUSTOM_SIDE = 8192;
/** Most pixels in one custom file (keeps memory small on a phone). */
export const MAX_CUSTOM_PIXELS = 36e6;
const FITS = ["cover", "contain", "max"];

/**
 * Makes one preset from a typed size (Photoshop's Image Size box, Canva's "Custom size"). Everything is clamped, so a typo
 * or an untrusted model value can never give a huge or empty file.
 *
 * @param spec - Anything: `{w, h, fit, format, quality}`. `w` and `h` are whole pixels 1-8192 (a missing `h` = `w`); `fit`
 *   is cover / contain / max (default cover); `format` png / jpg / webp (default jpg); `quality` 1-100 (default 90).
 * @returns The preset (id `custom-WxH-fit-format`, so a file name is unique and says what it is), or undefined when the
 *   width is not a positive number.
 */
export function customPreset(spec) {
  if (!spec || typeof spec !== "object") return undefined;
  const side = (v) => { const n = Math.round(Number(v)); return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_CUSTOM_SIDE) : undefined; };
  const w = side(spec.w ?? spec.width);
  if (!w) return undefined;
  let h = side(spec.h ?? spec.height) ?? w;
  h = Math.max(1, Math.min(h, Math.floor(MAX_CUSTOM_PIXELS / w))); // a file of at most 36 megapixels
  const fit = FITS.includes(spec.fit) ? spec.fit : "cover";
  const format = spec.format === "png" || spec.format === "webp" ? spec.format : "jpg";
  const q = Math.round(Number(spec.quality));
  const quality = format === "png" ? 100 : Number.isFinite(q) ? Math.min(100, Math.max(1, q)) : 90;
  const label = fit === "max" ? `max ${w}` : `${w}x${h}`;
  return { id: `custom-${fit === "max" ? w : `${w}x${h}`}-${fit}-${format}`, he: `מותאם, ${label}`, en: `Custom, ${label}`, w, h: fit === "max" ? w : h, fit, format, quality };
}

/**
 * Cleans a list of typed sizes.
 *
 * @param list - Anything (the page's or the model's input).
 * @param room - How many presets the ticked ones already use (so the whole export stays within {@link MAX_PRESETS}).
 * @returns The valid presets, once each, at most {@link MAX_CUSTOM} and what is left of the room.
 */
export function cleanCustomPresets(list, room = 0) {
  const seen = new Set(), out = [];
  for (const spec of Array.isArray(list) ? list : []) {
    const p = customPreset(spec);
    if (!p || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out.slice(0, Math.max(0, Math.min(MAX_CUSTOM, MAX_PRESETS - room)));
}

/**
 * Where a picture goes inside a preset's size.
 *
 * @param sw - Picture width.
 * @param sh - Picture height.
 * @param preset - A preset (see {@link PRESETS}).
 * @returns `{w, h}` the file's size; `sx, sy, sw, sh` the part of the picture used; `dx, dy, dw, dh` where it lands in the
 *   file; `pad` true when the file has empty room round the picture.
 */
export function planExport(sw, sh, preset) {
  if (!(sw > 0 && sh > 0)) throw new Error("The picture has no size.");
  const tw = preset.w, th = preset.h;
  if (preset.fit === "max") {
    const k = Math.min(1, tw / Math.max(sw, sh));
    const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
    return { w, h, sx: 0, sy: 0, sw, sh, dx: 0, dy: 0, dw: w, dh: h, pad: false };
  }
  if (preset.fit === "contain") {
    const k = Math.min(tw / sw, th / sh);
    const dw = Math.max(1, Math.round(sw * k)), dh = Math.max(1, Math.round(sh * k));
    return { w: tw, h: th, sx: 0, sy: 0, sw, sh, dx: Math.floor((tw - dw) / 2), dy: Math.floor((th - dh) / 2), dw, dh, pad: dw < tw || dh < th };
  }
  // cover: the part of the picture that has the file's proportions, from the middle
  const ratio = tw / th;
  let cw = sw, ch = sh;
  if (sw / sh > ratio) cw = Math.max(1, Math.round(sh * ratio)); else ch = Math.max(1, Math.round(sw / ratio));
  return { w: tw, h: th, sx: Math.floor((sw - cw) / 2), sy: Math.floor((sh - ch) / 2), sw: cw, sh: ch, dx: 0, dy: 0, dw: tw, dh: th, pad: false };
}

/**
 * A safe file name for one output: the picture's name (letters, digits, Hebrew, dash, underscore) + the preset id.
 *
 * @param base - The picture's name (any text).
 * @param preset - A preset.
 * @returns For example `holiday-square-1080.jpg`.
 */
export function presetFileName(base, preset) {
  const clean = String(base ?? "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "picture";
  return `${clean}-${preset.id}.${preset.format}`;
}

/**
 * A safe file name for one layer: the layer's name (letters, digits, Hebrew, dash, underscore) + the format, made
 * unique against the names already used (a second "Layer 1" becomes "Layer 1-2"). No path characters, no dots, so a
 * name can never escape the ZIP's root.
 *
 * @param name - The layer's name (any text).
 * @param format - "png", "jpg" or "webp".
 * @param used - The names already taken (a Set, or a list).
 * @returns For example `Layer 1.png`, or `Layer 1-2.png` when the first is taken.
 */
export function layerFileName(name, format, used) {
  const clean = String(name ?? "").replace(/\.[a-z0-9]{2,5}$/i, "").replace(/[\\/:*?"<>|\p{Cc}]+/gu, "-").replace(/\s+/g, " ").trim().slice(0, 60) || "layer";
  const taken = used instanceof Set ? used : new Set(used ?? []);
  let file = `${clean}.${format}`;
  for (let n = 2; taken.has(file); n++) file = `${clean}-${n}.${format}`;
  taken.add(file);
  return file;
}

/**
 * The format a layer export writes in: "png", "jpg" or "webp" (anything else, or nothing, is PNG).
 *
 * @param format - Anything (the dialog's select, a model's value).
 * @returns "png", "jpg" or "webp".
 */
export function cleanLayerFormat(format) {
  return format === "jpg" || format === "webp" ? format : "png";
}

/**
 * Plans a folder export (Photoshop's Export Layers to Files): one file per visible top-level layer, or per visible
 * group when `groups` is given (a group's members are exported as one file, not one by one). Hidden layers and
 * hidden groups are skipped, as are guides and adjustment layers (they have no picture of their own). The plan keeps
 * the chosen format and quality, and every file name is safe and unique.
 *
 * @param layers - The stack, bottom first: `{name, visible, gid?, guide?, adj?}`.
 * @param groups - The groups: `{id, name, visible, parent?}` (a layer's `gid` names its innermost group).
 * @param opts - `{format, quality}`: the format ("png" / "jpg" / "webp") and the quality 1-100 (PNG ignores it).
 * @returns `[{name, format, quality, kind, layer}]`, one per exported layer or group; `layer` is the layer
 *   or group record, so the editor can draw it alone.
 */
export function planLayerExport(layers, groups = [], opts = {}) {
  const format = cleanLayerFormat(opts.format);
  const q = Math.round(Number(opts.quality));
  const quality = format === "png" ? 100 : Number.isFinite(q) ? Math.min(100, Math.max(1, q)) : 90;
  const folders = Array.isArray(groups) ? groups.filter(Boolean) : [];
  const byId = new Map(folders.map((g) => [g.id, g]));
  const visibleFolders = new Set();
  const used = new Set();
  const out = [];
  const add = (name, layer, kind) => out.push({ name: layerFileName(name, format, used), format, quality, kind, layer });
  for (const l of Array.isArray(layers) ? layers : []) {
    if (!l || l.visible === false || l.guide || l.adj) continue;
    const path = pathOf(folders, l.gid);
    if (!path.length) add(l.name, l, "layer");
    else if (path.every((id) => byId.get(id).visible !== false)) visibleFolders.add(path[0]);
  }
  for (const g of folders) {
    if (visibleFolders.has(g.id)) add(g.name, g, "group");
  }
  return out;
}

/**
 * Plans a top-level group's standalone render using the editor's stack indices.
 * @param layers - The document's layer stack, bottom first.
 * @param groups - The document's groups.
 * @param group - The top-level group to render on a transparent canvas.
 * @returns The compositor steps for that group alone.
 */
export function planGroupExport(layers, groups, group) {
  // A pass-through root needs its own step when exported. Nested groups retain their original blending.
  const root = group.blend === "pass" ? { ...group, blend: "source-over" } : group;
  const steps = planGroups(layers, groups.map((g) => g.id === root.id ? root : g));
  return steps.filter((step) => step.t === "group" && step.group === root);
}

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
/** @param bytes - A Uint8Array. @returns Its CRC-32. */
export function crc32(bytes) { let c = 0xffffffff; for (let i = 0; i < bytes.length; i++) c = CRC[(c ^ bytes[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/**
 * A ZIP file (stored, not compressed: pictures are already compressed) of the given files.
 *
 * @param files - `{name, data}`; names are UTF-8, unique, no folders.
 * @returns The ZIP's bytes.
 */
export function makeZip(files) {
  const enc = new globalThis.TextEncoder(), chunks = [], central = [];
  let offset = 0;
  const u16 = (v) => [v & 255, (v >>> 8) & 255], u32 = (v) => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  for (const f of files) {
    const name = enc.encode(String(f.name).replace(/[\\/]/g, "_")), crc = crc32(f.data), size = f.data.length;
    const head = new Uint8Array([0x50, 0x4b, 3, 4, ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(size), ...u32(size), ...u16(name.length), ...u16(0)]);
    chunks.push(head, name, f.data);
    central.push(new Uint8Array([0x50, 0x4b, 1, 2, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0), ...u16(0), ...u16(0x21), ...u32(crc), ...u32(size), ...u32(size), ...u16(name.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset)]), name);
    offset += head.length + name.length + size;
  }
  const cdSize = central.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array([0x50, 0x4b, 5, 6, ...u16(0), ...u16(0), ...u16(files.length), ...u16(files.length), ...u32(cdSize), ...u32(offset), ...u16(0)]);
  const all = [...chunks, ...central, end], out = new Uint8Array(all.reduce((n, c) => n + c.length, 0));
  let p = 0;
  for (const c of all) { out.set(c, p); p += c.length; }
  return out;
}
