import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error the codemod is a plain .mjs script without types
import { transformCss, transformTsx } from "../../../scripts/codemod-design-tokens.mjs";

test("css: exact values become tokens, others stay", () => {
  const out = transformCss(".a { padding: 8px 12px; gap: 6px; font-size: 14px; border-radius: calc(16px * var(--r-scale, 1)); }");
  assert.equal(out, ".a { padding: var(--sp-2) var(--sp-3); gap: 6px; font-size: var(--fs-3); border-radius: var(--r-3); }");
});

test("css: calc, negative and custom properties are untouched; plain radius stays", () => {
  const src = ".b { margin: -8px; padding: calc(8px + 2px); --sp-x: 8px; border-radius: 6px; font-size: 13px; }";
  assert.equal(transformCss(src), src);
});

test("tsx: only inline style objects, numbers and px strings", () => {
  assert.equal(transformTsx('<div style={{ gap: 8, fontSize: 12.5, marginTop: "16px", padding: "6px 12px" }} />'),
    '<div style={{ gap: "var(--sp-2)", fontSize: "var(--fs-2)", marginTop: "var(--sp-4)", padding: "6px 12px" }} />');
  const other = "const o = { gap: 8 };";
  assert.equal(transformTsx(other), other);
});
