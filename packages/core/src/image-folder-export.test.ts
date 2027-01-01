import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { safeFileName, cleanSuffix, cleanFolderPreset, cleanFolderPresets, scaledSize, uniqueFileName, planFolderExport, summarizeFolderExport } from "../../../plugins/image-editor/ui/folder-export.js";

test("safeFileName keeps Hebrew and drops Windows-forbidden characters", () => {
  assert.equal(safeFileName("חופשה"), "חופשה");
  assert.equal(safeFileName('a/b\\c:d*e?f"g<h>i|j'), "a-b-c-d-e-f-g-h-i-j");
  assert.equal(safeFileName("holiday.png"), "holiday");
  assert.equal(safeFileName("  .hidden.  "), "hidden");
  assert.equal(safeFileName(""), "picture");
  assert.equal(safeFileName("CON"), "CON-1");
  assert.equal(safeFileName("com1"), "com1-1");
  assert.equal(safeFileName("a".repeat(80)).length, 60);
});

test("cleanSuffix keeps letters and drops punctuation", () => {
  assert.equal(cleanSuffix("small"), "small");
  assert.equal(cleanSuffix("  small / web  "), "small-web");
  assert.equal(cleanSuffix("---"), "");
  assert.equal(cleanSuffix(""), "");
});

test("cleanFolderPreset defaults and clamps", () => {
  assert.deepEqual(cleanFolderPreset({}), { format: "png", scale: 1, suffix: "" });
  assert.deepEqual(cleanFolderPreset({ format: "jpg", scale: 0.5, suffix: "small" }), { format: "jpg", scale: 0.5, suffix: "small" });
  assert.deepEqual(cleanFolderPreset({ format: "gif", scale: 99 }), { format: "png", scale: 4, suffix: "" });
  assert.deepEqual(cleanFolderPreset({ format: "webp", scale: 0.01 }), { format: "webp", scale: 0.1, suffix: "" });
  assert.equal(cleanFolderPreset(null), undefined);
  assert.equal(cleanFolderPreset("png"), undefined);
});

test("cleanFolderPresets dedupes and keeps order", () => {
  const list = cleanFolderPresets([
    { format: "png", scale: 1 },
    { format: "png", scale: 1 },
    { format: "jpg", scale: 0.5, suffix: "small" },
    null,
  ]);
  assert.deepEqual(list, [
    { format: "png", scale: 1, suffix: "" },
    { format: "jpg", scale: 0.5, suffix: "small" },
  ]);
  assert.deepEqual(cleanFolderPresets("nope"), []);
});

test("scaledSize rounds and never goes below 1x1", () => {
  assert.deepEqual(scaledSize(100, 50, 0.5), { width: 50, height: 25 });
  assert.deepEqual(scaledSize(101, 51, 0.5), { width: 51, height: 26 });
  assert.deepEqual(scaledSize(1, 1, 0.1), { width: 1, height: 1 });
  assert.deepEqual(scaledSize(10, 10, 2), { width: 20, height: 20 });
});

test("uniqueFileName adds -2, -3 before the extension", () => {
  const used = new Set(["holiday.png"]);
  assert.equal(uniqueFileName("holiday.png", used), "holiday-2.png");
  used.add("holiday-2.png");
  assert.equal(uniqueFileName("holiday.png", used), "holiday-3.png");
  assert.equal(uniqueFileName("other.png", used), "other.png");
});

test("planFolderExport builds safe, unique names with output sizes", () => {
  const plan = planFolderExport(
    [
      { name: "חופשה", width: 2000, height: 1000 },
      { name: "חופשה", width: 2000, height: 1000 },
      { name: "bad/name", width: 0, height: 10 },
      { name: "small", width: 100, height: 100 },
    ],
    [
      { format: "png", scale: 1 },
      { format: "jpg", scale: 0.5, suffix: "small" },
    ],
  );
  assert.deepEqual(plan, [
    { name: "חופשה.png", format: "png", width: 2000, height: 1000 },
    { name: "חופשה-small.jpg", format: "jpg", width: 1000, height: 500 },
    { name: "חופשה-2.png", format: "png", width: 2000, height: 1000 },
    { name: "חופשה-small-2.jpg", format: "jpg", width: 1000, height: 500 },
    { name: "small.png", format: "png", width: 100, height: 100 },
    { name: "small-small.jpg", format: "jpg", width: 50, height: 50 },
  ]);
  assert.deepEqual(planFolderExport([], [{ format: "png" }]), []);
  assert.deepEqual(planFolderExport([{ name: "x", width: 10, height: 10 }], []), []);
});

test("summarizeFolderExport counts files and formats", () => {
  const plan = planFolderExport(
    [{ name: "a", width: 10, height: 10 }, { name: "b", width: 10, height: 10 }],
    [{ format: "png", scale: 1 }, { format: "webp", scale: 0.5 }],
  );
  assert.deepEqual(summarizeFolderExport(plan), { count: 4, formats: { png: 2, jpg: 0, webp: 2 } });
  assert.deepEqual(summarizeFolderExport([]), { count: 0, formats: { png: 0, jpg: 0, webp: 0 } });
});
