import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const css = readFileSync(new URL("./design-canvas.css", import.meta.url), "utf8");
const tsx = readFileSync(new URL("./DesignCanvas.tsx", import.meta.url), "utf8");

test("the full picture is opaque, so a narrow design (a panel) never shows the small picture of another shape around it", () => {
  const rule = css.match(/\.dcv-frame img\.dcv-full\s*\{([^}]*)\}/g)?.join(" ") ?? "";
  assert.match(rule, /background:\s*var\(--panel/);
});

test("the bar's room is under the pictures, never between the label and them", () => {
  const art = tsx.slice(tsx.indexOf("function Artboard"));
  assert.ok(art.indexOf("<Pair") < art.indexOf("height: ARTBOARD.bar"), "the bar slot comes after the pictures");
});

test("the category sidebar turns into a drawer on a narrow canvas and no text may leave its box", () => {
  assert.match(css, /@container \(max-width: 760px\)[\s\S]*\.dcv-side\.open/);
  assert.match(css, /\.dcv-side \.dcv-chip-name\s*\{[^}]*text-overflow: ellipsis/);
  // The category rail must never share the pill style of the small Previous/New tag (it made the rail an oval with cut-off text).
  assert.doesNotMatch(css, /\.dcv-side\s*,|,\s*\.dcv-side\s*\{/);
  assert.match(css, /\.dcv-menu-name\s*\{[^}]*text-overflow: ellipsis/);
});
