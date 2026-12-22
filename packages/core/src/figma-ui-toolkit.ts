/**
 * Figma tokens → engine-ready UI files (pure functions, no network):
 *
 * - `toDtcg`: the W3C Design Tokens (DTCG) JSON;
 * - `toUss`: a Unity UI Toolkit style sheet (`:root` custom properties);
 * - `ussNineSlice`: a USS rule with `-unity-slice-*` for a 9-slice picture;
 * - `mirrorUssRtl`: flips left/right for Hebrew (right-to-left) layouts;
 * - `uiAssetPath`: where a picture goes (`Assets/UI` for Unity, `Content/UI` for Unreal).
 */

import type { FigmaToken } from "./figma.js";

type DtcgLeaf = { $value: string; $type?: "color" | "dimension" | "fontFamily" | "number" };
/** A DTCG token tree: groups of groups, with leaves holding `$value`. */
export type DtcgTree = { [key: string]: DtcgTree | DtcgLeaf };

function kind(value: string): DtcgLeaf["$type"] {
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(value)) return "color";
  if (/^-?\d+(\.\d+)?$/.test(value)) return "number";
  return "fontFamily";
}

/** Figma names use `/` for groups ("Brand/Primary"); DTCG nests them. */
export function toDtcg(tokens: FigmaToken[]): DtcgTree {
  const root: DtcgTree = {};
  for (const t of tokens) {
    const parts = t.name.split("/").map((p) => p.trim()).filter(Boolean);
    if (!parts.length || parts.some((p) => p === "__proto__" || p === "constructor" || p === "prototype")) continue;
    let node = root;
    for (const p of parts.slice(0, -1)) {
      const next = node[p];
      node = node[p] = next && !("$value" in next) ? (next as DtcgTree) : {};
    }
    node[parts[parts.length - 1]!] = { $value: t.$value, $type: kind(t.$value) };
  }
  return root;
}

/** A name safe as a USS custom property: `--brand-primary`. */
export function ussName(name: string): string {
  const s = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return `--${/^\d/.test(s) || !s ? `t-${s}` : s}`;
}

/** Colours and numbers become `:root` variables; fonts are left out (Unity needs a font asset, not a name). */
export function toUss(tokens: FigmaToken[]): string {
  const seen = new Set<string>();
  const lines: string[] = [];
  for (const t of tokens) {
    const k = kind(t.$value);
    if (k === "fontFamily") continue;
    const n = ussName(t.name);
    if (seen.has(n)) continue;
    seen.add(n);
    lines.push(`    ${n}: ${k === "number" ? `${t.$value}px` : t.$value};`);
  }
  return `:root {\n${lines.join("\n")}\n}\n`;
}

/** A USS rule for a 9-slice picture; `slice` is the border in pixels (top, right, bottom, left). */
export function ussNineSlice(className: string, texture: string, slice: [number, number, number, number]): string {
  const cls = className.replace(/[^A-Za-z0-9_-]/g, "-");
  const [t, r, b, l] = slice.map((n) => Math.max(0, Math.round(n)));
  const url = texture.replace(/["\\]/g, "");
  return `.${cls} {\n    background-image: url("${url}");\n    -unity-slice-top: ${t};\n    -unity-slice-right: ${r};\n    -unity-slice-bottom: ${b};\n    -unity-slice-left: ${l};\n}\n`;
}

const FLIP = (s: string) => s.replace(/left|right/g, (m) => (m === "left" ? "right" : "left"));

/** Mirrors a style sheet for right-to-left: left/right properties and values swap, row direction reverses. */
export function mirrorUssRtl(uss: string): string {
  return uss
    .split("\n")
    .map((line) => {
      const m = /^(\s*)([\w-]+)\s*:\s*(.*);$/.exec(line);
      if (!m) return line;
      const [, ind, prop, val] = m as unknown as [string, string, string, string];
      if (prop === "flex-direction") return `${ind}flex-direction: ${val === "row" ? "row-reverse" : val === "row-reverse" ? "row" : val};`;
      if (prop === "-unity-text-align") return `${ind}${prop}: ${FLIP(val)};`;
      if (prop === "-unity-slice-left" || prop === "-unity-slice-right") return `${ind}${FLIP(prop)}: ${val};`;
      if (/(^|-)(left|right)(-|$)/.test(prop)) return `${ind}${FLIP(prop)}: ${val};`;
      return line;
    })
    .join("\n");
}

/** Where a UI picture goes in the game project; the file name is cleaned (no folders, no `..`). */
export function uiAssetPath(engine: "unity" | "unreal", fileName: string): string {
  const base = fileName.split(/[\\/]/).pop()!.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") || "image.png";
  return `${engine === "unity" ? "Assets/UI" : "Content/UI"}/${base}`;
}
