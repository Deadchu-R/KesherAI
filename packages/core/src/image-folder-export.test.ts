import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser JS, no types
import { planLayerExport, planGroupExport, layerFileName, cleanLayerFormat, makeZip } from "../../../plugins/image-editor/ui/export-presets.js";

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
    [L("In hidden", { gid: 1 }), L("Hidden member", { gid: 2, visible: false }), L("Solo")],
    [{ id: 1, name: "Hidden", visible: false }, { id: 2, name: "Empty", visible: true }],
    { format: "png", quality: 90 },
  );
  assert.deepEqual(plan.map((p) => p.name), ["Solo.png"]);
});

test("planLayerExport: a visible nested layer produces one file for its top-level group", () => {
  const plan = planLayerExport(
    [L("Visible", { gid: 2 }), L("Behind hidden parent", { gid: 4 }), L("Behind hidden child", { gid: 6 })],
    [
      { id: 1, name: "Outer", visible: true },
      { id: 2, name: "Inner", visible: true, parent: 1 },
      { id: 3, name: "Hidden root", visible: false },
      { id: 4, name: "Visible child", visible: true, parent: 3 },
      { id: 5, name: "Root with no visible pixels", visible: true },
      { id: 6, name: "Hidden child", visible: false, parent: 5 },
    ],
  );
  assert.deepEqual(plan.map((p) => [p.name, p.kind]), [["Outer.png", "group"]]);
});

test("planGroupExport: the compositor receives both group masks and opacities", () => {
  const root = { id: 1, visible: true, blend: "pass", opacity: 0.5, mask: {} };
  const child = { id: 2, visible: true, blend: "multiply", opacity: 0.25, mask: {}, parent: 1 };
  const hidden = { id: 3, visible: false, blend: "pass", opacity: 1, parent: 1 };
  const layer = { blend: "source-over", opacity: 1 };
  const layers = [
    L("Outside", layer),
    L("Nested", { ...layer, gid: 2 }),
    L("Hidden", { ...layer, gid: 3 }),
    L("Guide", { ...layer, gid: 2, guide: true }),
  ];
  assert.deepEqual(planGroupExport(layers, [root, child, hidden], root), [{
    t: "group",
    group: { ...root, blend: "source-over" },
    items: [{ t: "group", group: child, items: [{ t: "layer", i: 1 }] }],
  }]);
  assert.equal(root.blend, "pass");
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
  assert.equal(layerFileName("a\u0000\u001fb", "png", new Set()), "a-b.png");
});

test("the ZIP holds one entry per planned file", () => {
  const plan = planLayerExport([L("One"), L("Two"), L("Hidden", { visible: false })], [], { format: "png", quality: 90 });
  const z = Buffer.from(makeZip(plan.map((p, i) => ({ name: p.name, data: new Uint8Array([i + 1]) }))));
  assert.equal(z.toString("latin1", 0, 4), "PK\x03\x04");
  assert.equal(z.readUInt16LE(z.length - 12), plan.length);
  assert.equal(plan.length, 2);
});
