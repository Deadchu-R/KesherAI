import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { folderFileBase, planFolderExport } from "../../../plugins/image-editor/ui/folder-export.js";

/** A plain layer record for the folder-export tests. */
const L = (id: number, extra: Record<string, unknown> = {}) => ({ id, name: `layer ${id}`, visible: true, ...extra });
/** A plain group record for the folder-export tests. */
const G = (id: number, name: string, extra: Record<string, unknown> = {}) => ({ id, name, visible: true, ...extra, ...(extra.parent === undefined ? {} : {}) });

test("planFolderExport: one picture per top-level folder, nested folders included, bottom first", () => {
  const layers = [
    L(1, { gid: 2 }), // inner folder, bottom
    L(2, { gid: 1 }), // outer folder, direct member
    L(3, { gid: 1 }), // outer folder, above the inner one
    L(4), // loose layer, not in any folder
    L(5, { gid: 3 }), // second top-level folder
  ];
  const groups = [G(1, "Outer", { parent: undefined }), G(2, "Inner", { parent: 1 }), G(3, "Second")];
  const plan = planFolderExport(layers, groups);
  assert.deepEqual(plan.map((p: { gid: number }) => p.gid), [1, 3]);
  assert.deepEqual(plan[0].layers, [1, 2, 3], "nested folder's layers come first, in stack order");
  assert.deepEqual(plan[1].layers, [5]);
  assert.equal(plan[0].file, "Outer.png");
  assert.equal(plan[1].file, "Second.png");
  assert.equal(plan[0].skipped, undefined);
});

test("planFolderExport: a hidden folder is skipped as hidden, a hidden layer is left out", () => {
  const layers = [L(1, { gid: 1 }), L(2, { gid: 1, visible: false }), L(3, { gid: 2 }), L(4, { gid: 2 })];
  const groups = [G(1, "Hidden", { visible: false }), G(2, "Shown")];
  const plan = planFolderExport(layers, groups);
  assert.equal(plan[0].skipped, "hidden");
  assert.deepEqual(plan[0].layers, []);
  assert.deepEqual(plan[1].layers, [3, 4]);
  // a hidden folder above a nested one hides the whole subtree
  const nested = planFolderExport([L(1, { gid: 2 })], [G(1, "Top", { visible: false }), G(2, "Child", { parent: 1 })]);
  assert.equal(nested[0].skipped, "hidden");
  assert.deepEqual(nested[0].layers, []);
});

test("planFolderExport: a folder with no visible layer is empty", () => {
  const layers = [L(1, { gid: 1, visible: false }), L(2)]; // layer 2 is loose: group 2 has no members at all
  const groups = [G(1, "AllHidden"), G(2, "NoLayers")];
  const plan = planFolderExport(layers, groups);
  assert.equal(plan[0].skipped, "empty");
  assert.equal(plan[1].skipped, "empty");
  assert.deepEqual(plan[0].layers, []);
  assert.deepEqual(plan[1].layers, []);
});

test("planFolderExport: duplicate names get a number, Hebrew names stay", () => {
  const layers = [L(1, { gid: 1 }), L(2, { gid: 2 }), L(3, { gid: 3 })];
  const groups = [G(1, "תיקייה"), G(2, "תיקייה"), G(3, "תיקייה")];
  const plan = planFolderExport(layers, groups);
  assert.deepEqual(plan.map((p: { file: string }) => p.file), ["תיקייה.png", "תיקייה-2.png", "תיקייה-3.png"]);
});

test("folderFileBase: dangerous names are cleaned, reserved Windows names get a suffix", () => {
  assert.equal(folderFileBase("a/b\\c:d*e?f\"g<h>i|j"), "a-b-c-d-e-f-g-h-i-j");
  assert.equal(folderFileBase("CON"), "CON-1");
  assert.equal(folderFileBase("con"), "con-1");
  assert.equal(folderFileBase("  ...  "), "folder");
  assert.equal(folderFileBase(""), "folder");
  assert.equal(folderFileBase("תיקייה/שם"), "תיקייה-שם");
  assert.equal(folderFileBase("a".repeat(200)).length, 80);
});

test("planFolderExport: format option, unknown format falls back to png", () => {
  const layers = [L(1, { gid: 1 })];
  const groups = [G(1, "One")];
  assert.equal(planFolderExport(layers, groups, { format: "jpg" })[0].file, "One.jpg");
  assert.equal(planFolderExport(layers, groups, { format: "webp" })[0].file, "One.webp");
  assert.equal(planFolderExport(layers, groups, { format: "gif" })[0].file, "One.png");
  assert.equal(planFolderExport(layers, groups)[0].file, "One.png");
});

test("folderFileBase: no path parts or characters Windows refuses, never empty", () => {
  for (const name of ["../..\\etc/passwd", 'a<b>c:"d"|e?f*', "name. ", "\u0001x\u001f"]) {
    assert.match(folderFileBase(name), /^[\p{L}\p{N}_-]+$/u, JSON.stringify(name));
  }
  assert.equal(folderFileBase("..."), "folder");
});
