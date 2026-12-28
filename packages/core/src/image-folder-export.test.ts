import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { planLayerExport, layerFileName, cleanLayerFormat, makeZip } from "../../../plugins/image-editor/ui/export-presets.js";

const L = (name, extra = {}) => ({ name, visible: true, ...extra });

test("planLayerExport: one file per visible top-level layer, hidden skipped", () => {
  const plan = planLayerExport([
    L("Background"),
    L("Hidden", { visible: false }),
    L("Top"),
    L("Guide", { guide: true }),
    L("Levels", { adj: { kind: "levels" } }),
  ], [], { format: "png", quality: 90 });
  assert.deepEqual(plan.map((p) => p.name), ["Background.png", "Top.png"]);
  assert.ok(plan.every((p) => p.format === "png" && p.kind === "layer"));
});

test("planLayerExport: names are safe and unique, format kept", () => {
  const plan = planLayerExport([
    L("Layer 1"), L("Layer 1"), L("a/b\\c:d*e?f"), L(""), L("  "), L("Layer 1"),
  ], [], { format: "jpg", quality: 80 });
  assert.equal(plan.length, 6);
  assert.equal(new Set(plan.map((p) => p.name)).size, 6);
  assert.ok(plan.every((p) => p.format === "jpg" && p.quality === 80));
  assert.ok(plan.every((p) => !/[\\/:*?"<>|]/.test(p.name) && p.name.endsWith(".jpg")));
  assert.equal(plan[0].name, "Layer 1.jpg");
  assert.equal(plan[1].name, "Layer 1-2.jpg");
  assert.equal(plan[5].name, "Layer 1-3.jpg");
  assert.equal(plan[3].name, "layer.jpg");
  assert.equal(plan[4].name, "layer-2.jpg");
});

test("planLayerExport: a visible group is one file, its members are not listed", () => {
  const plan = planLayerExport([
    L("Member", { gid: 1 }),
    L("Hidden member", { gid: 1, visible: false }),
    L("Solo"),
  ], [{ id: 1, name: "Folder", visible: true }], { format: "webp", quality: 70 });
  assert.deepEqual(plan.map((p) => [p.name, p.kind]), [["Solo.webp", "layer"], ["Folder.webp", "group"]]);
  assert.equal(plan[1].quality, 70);
});

test("planLayerExport: hidden group and empty group are skipped", () => {
  const plan = planLayerExport(
    [L("In hidden", { gid: 1 }), L("In empty", { gid: 2 }), L("Solo")],
    [{ id: 1, name: "Hidden", visible: false }, { id: 2, name: "Empty", visible: true }],
    { format: "png", quality: 90 },
  );
  assert.deepEqual(plan.map((p) => p.name), ["Solo.png", "Empty.png"]);
});

test("planLayerExport: PNG quality is 100, bad quality is clamped", () => {
  assert.equal(planLayerExport([L("A")], [], { format: "png", quality: 12 })[0].quality, 100);
  assert.equal(planLayerExport([L("A")], [], { format: "jpg", quality: 250 })[0].quality, 100);
  assert.equal(planLayerExport([L("A")], [], { format: "jpg", quality: 0 })[0].quality, 1);
  assert.equal(planLayerExport([L("A")], [], { format: "jpg", quality: "x" })[0].quality, 90);
  assert.equal(planLayerExport([L("A")], [], { format: "gif", quality: 90 })[0].format, "png");
  assert.equal(cleanLayerFormat("webp"), "webp");
  assert.equal(cleanLayerFormat("jpg"), "jpg");
  assert.equal(cleanLayerFormat("png"), "png");
  assert.equal(cleanLayerFormat(""), "png");
});

test("layerFileName: dedupes against a Set and a list", () => {
  const used = new Set();
  assert.equal(layerFileName("Layer 1", "png", used), "Layer 1.png");
  assert.equal(layerFileName("Layer 1", "png", used), "Layer 1-2.png");
  assert.equal(layerFileName("Layer 1", "png", ["Layer 1.png"]), "Layer 1-2.png");
  assert.equal(layerFileName("a/b", "jpg", new Set()), "a-b.jpg");
});

test("the ZIP holds one entry per planned file", () => {
  const plan = planLayerExport([L("One"), L("Two"), L("Hidden", { visible: false })], [], { format: "png", quality: 90 });
  const z = Buffer.from(makeZip(plan.map((p, i) => ({ name: p.name, data: new Uint8Array([i + 1]) }))));
  assert.equal(z.toString("latin1", 0, 4), "PK\x03\x04");
  const names = [...z.toString("latin1").matchAll(/PK\x01\x02/g)].length;
  assert.equal(names, plan.length);
  assert.equal(plan.length, 2);
});
