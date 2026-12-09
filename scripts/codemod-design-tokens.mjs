// Deterministic codemod (no LLM): moves hard-coded radii, font sizes and spacing in apps/web CSS and inline TSX styles
// onto the design tokens in styles.css (`--r-*`, `--fs-*`, `--sp-*`), ONLY where the value equals a token exactly.
// Anything else stays and is listed in the report (docs/DESIGN_RULES.md section 1).
//
// Exactness rules (so nothing changes visually):
//   - radius: `calc(Npx * var(--r-scale, 1))` with N = 6 / 16 / 999 (the tokens carry the same scale); a plain `6px` is
//     left alone because a token would start following the user's radius setting.
//   - font-size: 11, 12.5, 14, 15, 18, 22 px (plain, no scale involved).
//   - spacing: 4, 8, 12, 16, 24, 32 px as whole values of padding / margin / gap (and their -block/-inline/-top...
//     forms); values inside calc()/var()/negative numbers are left alone.
//
// Usage: node scripts/codemod-design-tokens.mjs [--dry]   (prints the replacement counts and the unmapped values)
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const webSrc = join(root, "apps/web/src");
const dry = process.argv.includes("--dry");

const SP = { 4: "--sp-1", 8: "--sp-2", 12: "--sp-3", 16: "--sp-4", 24: "--sp-5", 32: "--sp-6" };
const FS = { 11: "--fs-1", 12.5: "--fs-2", 14: "--fs-3", 15: "--fs-4", 18: "--fs-5", 22: "--fs-6" };
const R = { 6: "--r-1", 10: "--r-2", 16: "--r-3", 999: "--r-pill" };
const SPACING_PROP = /^(padding|margin|gap|row-gap|column-gap)(-(top|bottom|left|right|block|inline)(-(start|end))?)?$/;

const stats = { radius: 0, fontSize: 0, spacing: 0 };
const unmapped = { radius: new Map(), fontSize: new Map(), spacing: new Map() };
const note = (kind, v) => unmapped[kind].set(v, (unmapped[kind].get(v) ?? 0) + 1);

/** Replaces the radius calc forms that equal a token. */
function mapRadius(value) {
  return value.replace(/calc\(\s*([0-9.]+)px\s*\*\s*var\(--r-scale,\s*1\)\s*\)/g, (all, n) => {
    const t = R[Number(n)];
    if (t) { stats.radius++; return `var(${t})`; }
    note("radius", `${n}px`);
    return all;
  });
}

/** Maps one whole CSS value of a spacing property, word by word; any function or negative number leaves it unchanged. */
function mapSpacing(value) {
  if (/[()]/.test(value) || /!important/.test(value)) return value;
  return value.split(/(\s+)/).map((w) => {
    const m = /^([0-9.]+)px$/.exec(w);
    if (!m) return w;
    const t = SP[Number(m[1])];
    if (t) { stats.spacing++; return `var(${t})`; }
    note("spacing", w);
    return w;
  }).join("");
}

/** One CSS declaration (property, value) to its new value. */
function mapDecl(prop, value) {
  if (prop.startsWith("--")) return value;
  if (prop === "border-radius" || /^border-.*-radius$/.test(prop)) return mapRadius(value);
  if (prop === "font-size") {
    const m = /^([0-9.]+)px$/.exec(value.trim());
    if (!m) return value;
    const t = FS[Number(m[1])];
    if (t) { stats.fontSize++; return `var(${t})`; }
    note("fontSize", value.trim());
    return value;
  }
  if (SPACING_PROP.test(prop)) return mapSpacing(value);
  return value;
}

/** Applies the declaration mapping to CSS text; the `:root` token block of styles.css is skipped (it defines the tokens). */
export function transformCss(css) {
  return css.replace(/(^|[;{\s])((?:--)?[a-z-]+)(\s*:\s*)([^;{}]+)(?=[;}])/g, (all, pre, prop, colon, value) => {
    if (prop.startsWith("--")) return all;
    const out = mapDecl(prop, value);
    return out === value ? all : pre + prop + colon + out;
  });
}

const TSX_PROPS = { fontSize: "font-size", gap: "gap", rowGap: "row-gap", columnGap: "column-gap" };
/** Applies the mapping to single-line inline `style={{ ... }}` objects in TSX (numbers and "Npx" strings). */
export function transformTsx(src) {
  return src.replace(/style=\{\{([^{}\n]*)\}\}/g, (all, body) => {
    const next = body.replace(/\b(fontSize|gap|rowGap|columnGap|(?:padding|margin)(?:Top|Bottom|Left|Right|Block|Inline)?(?:Start|End)?)\s*:\s*(?:"([0-9.]+)px"|([0-9.]+))(?=\s*[,}]|\s*$)/g,
      (m, prop, s, n) => {
        const num = Number(s ?? n);
        const css = TSX_PROPS[prop] ?? prop.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
        const tok = css === "font-size" ? FS[num] : SP[num];
        if (!tok) { if (num !== 0 && num !== 1) note(css === "font-size" ? "fontSize" : "spacing", `${num}px (tsx)`); return m; }
        stats[css === "font-size" ? "fontSize" : "spacing"]++;
        return `${prop}: "var(${tok})"`;
      });
    return next === body ? all : `style={{${next}}}`;
  });
}

function* walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) { if (name !== "node_modules") yield* walk(p); } else yield p;
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let changed = 0;
  for (const file of walk(webSrc)) {
    const isCss = file.endsWith(".css"), isTsx = file.endsWith(".tsx");
    if (!isCss && !isTsx) continue;
    const before = readFileSync(file, "utf8");
    const after = isCss ? transformCss(before) : transformTsx(before);
    if (after !== before) { changed++; if (!dry) writeFileSync(file, after); }
  }
  console.log(`${dry ? "[dry] " : ""}files changed: ${changed}; replaced: radius ${stats.radius}, font-size ${stats.fontSize}, spacing ${stats.spacing}`);
  for (const [k, m] of Object.entries(unmapped)) {
    const top = [...m].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([v, c]) => `${v}x${c}`).join(", ");
    console.log(`unmapped ${k} (${m.size} values): ${top}`);
  }
}
