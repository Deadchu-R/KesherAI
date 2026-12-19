/**
 * Checks the machine-checkable lines of docs/DESIGN_PRINCIPLES.md: the viewport meta, the phone rules in a11y.css,
 * logical-only CSS in the new layer and the contrast of the colour tokens in styles.css — plus the direction provider
 * (index.html, i18n.ts), the Hebrew/English font pairing and dark-mode.css's :root base styles.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const read = (name: string): string => readFileSync(new URL(name, import.meta.url), "utf8");
const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const a11y = read("./a11y.css");
const styles = read("./styles.css");
const dark = read("./dark-mode.css");

/** WCAG relative luminance of a #rrggbb colour. */
function lum(hex: string): number {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
}
/** WCAG contrast ratio of two #rrggbb colours. */
function ratio(a: string, b: string): number {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
}
/** APCA 0.0.98G lightness contrast |Lc| of text on a background (both #rrggbb). */
function apca(text: string, bg: string): number {
  const y = (hex: string): number => {
    const c = [1, 3, 5].map((i) => (parseInt(hex.slice(i, i + 2), 16) / 255) ** 2.4);
    const v = 0.2126729 * c[0]! + 0.7151522 * c[1]! + 0.072175 * c[2]!;
    return v < 0.022 ? v + (0.022 - v) ** 1.414 : v;
  };
  const [t, b] = [y(text), y(bg)];
  const s = b > t ? (b ** 0.56 - t ** 0.57) * 1.14 : (b ** 0.65 - t ** 0.62) * 1.14;
  return Math.abs(s) < 0.1 ? 0 : (Math.abs(s) - 0.027) * 100;
}
/** The value of a `--token: #rrggbb;` declaration in the first block that has it. */
function token(css: string, name: string): string {
  const m = new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})\\b`).exec(css);
  assert.ok(m, `token ${name} is missing`);
  return m[1]!;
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
  for (const t of ["--text", "--text-2", "--muted", "--accent"]) {
    for (const s of surfaces) assert.ok(ratio(token(styles, t), s) >= 4.5, `${t} on ${s}`);
  }
  const border = token(a11y, "--border-control");
  for (const s of surfaces) assert.ok(ratio(border, s) >= 3, `--border-control on ${s}`);
});

test("dark calibration (r-20261201-163): the four tiers, APCA for text, the accent button and the focus ring", (t) => {
  const surfaces = ["--bg", "--panel", "--panel-2", "--raised"].map((n) => token(styles, n).toLowerCase());
  assert.deepEqual([surfaces[0], surfaces[3]], ["#0f1115", "#242b38"]);
  for (const css of [styles, dark]) {
    for (const n of ["--bg", "--panel", "--panel-2", "--raised", "--text", "--text-2", "--muted", "--accent"]) {
      assert.equal(token(css, n).toLowerCase(), token(styles, n).toLowerCase(), `${n} matches in styles.css and dark-mode.css`);
    }
  }
  for (const s of surfaces) {
    const lc = (n: string): number => apca(token(styles, n), s);
    t.diagnostic(`${s}: text Lc ${lc("--text").toFixed(1)}, text-2 ${lc("--text-2").toFixed(1)}, muted ${lc("--muted").toFixed(1)}`);
    assert.ok(lc("--text-2") >= 50 && lc("--muted") >= 50 && lc("--accent") >= 50, `meta text Lc 50 on ${s}`);
    assert.ok(lc("--text") >= 93, `--text Lc 93 on ${s}`);
    assert.ok(ratio(token(a11y, "--focus-ring"), s) >= 3, `--focus-ring on ${s}`);
  }
  const [accent, ink] = [token(styles, "--accent"), token(styles, "--accent-ink")];
  assert.ok(ratio(ink, accent) >= 4.5, "primary button label 4.5:1");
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
