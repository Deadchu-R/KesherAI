/**
 * Item 16, step 1: scans KesherAI's design tokens (apps/web/src/styles.css `:root`, docs/DESIGN_RULES.md), the Gemini
 * design rules (tools/design/gemini-design-prompt.md) and the icon inventory (apps/web/src/ui/glyphs.ts).
 * Writes the style config a generate-icons run would read (icon-style.config.json next to it) and a review list.
 * Standalone: node tools/design/scenarios/icon-93-scan.mjs.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
const read = (p) => readFileSync(join(here, "../../../", p), "utf8");

const css = read("apps/web/src/styles.css");
const rules = read("apps/web/src/ui/glyphs.ts");
const gemini = read("tools/design/gemini-design-prompt.md");

const root = css.slice(css.indexOf(":root {"), css.indexOf("}", css.indexOf(":root {")));
const tokens = Object.fromEntries([...root.matchAll(/(--[\w-]+):\s*([^;\n]+)/g)].map((m) => [m[1], m[2].trim()]));
const body = rules.slice(rules.indexOf("export const GLYPHS"), rules.indexOf("\n};", rules.indexOf("export const GLYPHS")));
const glyphNames = [...body.matchAll(/^\s{2,4}(\w+):\s*\[/gm)].map((m) => m[1]);
const geminiLine = gemini.split(/\r?\n/).filter((l) => /icon|stroke|24|round/i.test(l)).slice(0, 12);
const ruleLines = rules.split(/\r?\n/).filter((l) => /icon|stroke width/i.test(l)).map((l) => l.trim()).slice(0, 12);

const config = {
  name: "kesherai",
  version: 1,
  source: { tokens: "apps/web/src/styles.css :root", rules: "docs/DESIGN_RULES.md", gemini: "tools/design/gemini-design-prompt.md" },
  tokens,
  ruleLines,
  geminiRules: geminiLine,
  inventory: glyphNames,
  style: {
    grid: 24,
    keyline: "20 px live area, 2 px padding inside the 24 grid",
    stroke: 1.5, // DESIGN_RULES.md §5: one stroke width, 1.5 (LineIcon draws 1.6 today)
    caps: "round",
    joins: "round",
    fill: "none",
    optical: "circles and diagonals 4 % larger than squares (optical correction)",
    colour: "currentColor; --accent only for the selected item, --live only for work running now",
    sizes: { menu: 18, tile: 20, hero: 24, touch: 44 },
  },
};
writeFileSync(join(here, "icon-style.config.json"), JSON.stringify(config, null, 2) + "\n");
console.log(JSON.stringify({ tokens: Object.keys(tokens).length, glyphs: glyphNames.length, gemini: geminiLine.length }));