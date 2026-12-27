import { test } from "node:test";
import assert from "node:assert/strict";
import { pageRenderSize } from "./pdf-pages.js";

test("pageRenderSize keeps the page's ratio at the target width", () => {
  assert.deepEqual(pageRenderSize(612, 792, 720), { width: 720, height: 931 });
  assert.deepEqual(pageRenderSize(612, 792, 1600), { width: 1600, height: 2069 });
  assert.equal(pageRenderSize(0, 792, 720), undefined);
  assert.equal(pageRenderSize(612, 0, 720), undefined);
  assert.equal(pageRenderSize(612, 792, 0), undefined);
});
