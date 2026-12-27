import { test } from "node:test";
import assert from "node:assert/strict";
import { pageRenderSize, renderScript } from "./pdf-pages.js";

test("pageRenderSize keeps the page's ratio at the target width", () => {
  assert.deepEqual(pageRenderSize(612, 792, 720), { width: 720, height: 931 });
  assert.deepEqual(pageRenderSize(612, 792, 1600), { width: 1600, height: 2070 });
  assert.equal(pageRenderSize(0, 792, 720), undefined);
  assert.equal(pageRenderSize(612, 0, 720), undefined);
  assert.equal(pageRenderSize(612, 792, 0), undefined);
});

test("a very tall page is drawn narrower, so the picture stays small", () => {
  assert.deepEqual(pageRenderSize(100, 10_000, 720), { width: 28, height: 2800 });
});

test("the drawing script has balanced quotes and takes only whole numbers", () => {
  const script = renderScript(1.9, [1, 2.5, -3], 720.7);
  assert.equal([...script.matchAll(/"/g)].length % 2, 0, "a stray quote would break the whole script");
  assert.ok(script.includes("$dw=[double]720;"));
  assert.ok(script.includes("$ids=@(0)"));
  assert.ok(script.includes("$p.Dispose()};[Console]::Out.Write"));
});
