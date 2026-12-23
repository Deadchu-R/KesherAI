import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (name: string) => readFileSync(new URL(`../../../plugins/image-editor/ui/${name}`, import.meta.url), "utf8");

test("picture editor: on a computer the layer list keeps its room while the panels above it scroll or fold", () => {
  const css = read("editor.css");
  const wide = css.slice(css.indexOf("A short computer screen"));
  assert.match(wide, /\.dock > \.grow-panel \{ min-height: min\(440px, 62%\); \}/);
  assert.match(wide, /\.grow-panel \.layers \{ min-height: 168px; \}/);
  assert.match(wide, /\.dock > \.ai-panel > \.tabpage \{ overflow: auto; \}/);
  assert.match(wide, /\.ai-panel\.folded > \.tabpage \{ display: none; \}/);
  assert.match(read("editor.js"), /classList\.toggle\("folded"\)/);
});
