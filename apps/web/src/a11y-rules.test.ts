/**
 * Checks the machine-checkable lines of docs/DESIGN_PRINCIPLES.md: the viewport meta, the phone rules in a11y.css,
 * logical-only CSS in the new layer and the contrast of the colour tokens in styles.css — plus the direction provider
 * (index.html, i18n.ts), the Hebrew/English font pairing and dark-mode.css's :root base styles.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { resolveAppearance } from "@kesher/shared";

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const a11y = read("./a11y.css");
const styles = read("./styles.css");
const dark = read("./dark-mode.css");

/** WCAG relative luminance of an absolute OKLCH or legacy hex colour. */
function lum(hex: string): number {
  const oklch = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(hex);
  if (oklch) {
    const [, lightness = 0, chroma = 0, hue = 0] = oklch.map(Number);
    const angle = hue * Math.PI / 180;
    const a = chroma * Math.cos(angle);
    const b = chroma * Math.sin(angle);
    const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    const blue = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
    return 0.2126 * r + 0.7152 * g + 0.0722 * blue;
  }
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
/** WCAG contrast ratio of two palette colours. */
function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
/** Resolves the first declaration of a token and its aliases. */
function token(css: string, name: string, seen = new Set<string>()): string {
  assert.ok(!seen.has(name), `cyclic token reference to ${name}`);
  seen.add(name);
  const value = new RegExp(`(?:^|[\\s;{])${name}:\\s*([^;]+);`).exec(css)?.[1]?.trim();
  assert.ok(value, `token ${name} is missing`);
  const alias = /^var\((--[\w-]+)\)$/.exec(value);
  return alias ? token(css, alias[1]!, seen) : value;
}

test("viewport: covers the notch, resizes with the keyboard, never blocks zoom", () => {
  const meta = /<meta name="viewport" content="([^"]+)"/.exec(html)?.[1] ?? "";
  assert.match(meta, /viewport-fit=cover/);
  assert.match(meta, /interactive-widget=resizes-content/);
  assert.doesNotMatch(meta, /maximum-scale|user-scalable\s*=\s*no/);
});

test("phone rules: 16 px fields, 44 px targets and the keyboard inset exist", () => {
  const coarse = a11y.slice(a11y.indexOf("@media (pointer: coarse)"));
  assert.match(coarse, /textarea[^{]*\{\s*font-size:\s*16px/);
  assert.match(coarse, /min-height:\s*44px/);
  assert.match(coarse, /var\(--kb-inset/);
});

test("a11y.css uses logical properties only", () => {
  const body = a11y.replace(/\/\*[\s\S]*?\*\//g, "");
  assert.doesNotMatch(body, /(^|[\s;{])(left|right|margin-left|margin-right|padding-left|padding-right)\s*:/);
  assert.doesNotMatch(body, /text-align:\s*(left|right)/);
});

test("colour tokens: text 4.5:1 on every surface, control border 3:1", () => {
  const surfaces = ["--bg", "--panel", "--panel-2", "--raised"].map((n) => token(styles, n));
  for (const t of ["--text", "--text-2", "--muted", "--accent", "--good", "--warn", "--bad"]) {
    for (const s of surfaces) assert.ok(ratio(token(styles, t), s) >= 4.5, `${t} on ${s}`);
  }
  const border = token(styles, "--border-control");
  for (const s of surfaces) assert.ok(ratio(border, s) >= 3, `--border-control on ${s}`);
});

test("feedback tokens meet 4.5:1 in the Graphite and Paper presets", () => {
  const light = styles.match(/:root\[data-light="1"\]\s*\{([^}]+)\}/)?.[1];
  assert.ok(light, "Paper has light theme role overrides");
  const paper = resolveAppearance({ preset: "paper" }).colors;
  for (const name of ["--good", "--warn", "--bad"]) {
    assert.ok(ratio(token(styles, "--on-feedback"), token(styles, name)) >= 4.5, `${name} fill in Graphite`);
    const lightTokens = light + styles;
    const foreground = token(lightTokens, name);
    assert.ok(ratio(token(lightTokens, "--on-feedback"), foreground) >= 4.5, `${name} fill in Paper`);
    for (const key of ["bg", "panel", "panel-2", "raised"] as const) {
      const surface = paper?.[key];
      assert.ok(surface && ratio(foreground, surface) >= 4.5, `${name} on Paper ${key}`);
    }
  }
});

test("migrated stylesheets avoid hex, RGB, HSL and physical side spacing", () => {
  for (const file of [
    "styles.css", "a11y.css", "control-card.css", "flights.css", "pages/logs-page.css", "scene-diff.css",
  ]) {
    const css = read(`./${file}`).replace(/\/\*[\s\S]*?\*\//g, "");
    assert.doesNotMatch(css, /#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})\b|\b(?:rgba?|hsla?)\(/i, file);
    assert.doesNotMatch(css, /\b(?:margin|padding)-(?:left|right)\s*:/, file);
  }
});

test("direction provider: index.html paints RTL, setLocale maps locale to dir", () => {
  assert.match(html, /<html lang="he" dir="rtl">/);
  const i18n = read("./i18n.ts");
  assert.match(i18n, /documentElement\.lang = locale;/);
  assert.match(i18n, /documentElement\.dir = locale === "he" \? "rtl" : "ltr";/);
});

test("font pairing: Heebo for both scripts, IBM Plex Mono for code", () => {
  assert.match(styles, /font-family:\s*Heebo,\s*Rubik,\s*system-ui/);
  assert.match(styles, /\.mono,\s*code,\s*pre\s*\{\s*font-family:\s*"IBM Plex Mono"/);
});

test("dark-mode.css: :root tokens, the font pairing and code pinned LTR", () => {
  assert.match(dark, /:root\s*\{/, "the base styles start from :root");
  const tiers = ["--bg", "--panel", "--panel-2", "--raised"].map((n) => token(dark, n));
  assert.equal(tiers.length, 4, "the four surface tiers are defined");
  assert.match(dark, /font-family:\s*Heebo,\s*Rubik,\s*system-ui/, "one family carries Hebrew and Latin");
  assert.match(dark, /direction:\s*ltr/, "code and telemetry stay LTR in either language");
  assert.match(dark, /unicode-bidi:\s*isolate/, "code is isolated from the line around it");
  for (const t of ["--text", "--text-2"]) for (const s of tiers) assert.ok(ratio(token(dark, t), s) >= 4.5, `${t} on ${s}`);
});

test("design scale tokens (docs/DESIGN_RULES.md): spacing, type and radius exist in :root", () => {
  for (const t of ["--sp-1", "--sp-6", "--fs-1", "--fs-6", "--r-1", "--r-3", "--r-pill"]) {
    assert.match(styles, new RegExp(`${t}:\\s*\\S`), `${t} is defined`);
  }
});
