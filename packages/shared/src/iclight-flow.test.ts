import { test } from "node:test";
import assert from "node:assert/strict";
import { buildIcLightFlow, ICLIGHT_CHECKPOINT, ICLIGHT_UNET, type IcLightRequest } from "./iclight-flow.js";

const base: IcLightRequest = {
  texture: "brick.png",
  direction: "left",
  prompt: "warm sunlight",
  seed: 7,
  steps: 20,
  width: 512,
  height: 256,
};

const OUTPUTS: Record<string, number> = {
  CheckpointLoaderSimple: 3,
  LoadAndApplyICLightUNet: 1,
  CLIPTextEncode: 1,
  LoadImage: 2,
  ImageScale: 1,
  VAEEncode: 1,
  LightSource: 1,
  ICLightConditioning: 3,
  KSampler: 1,
  VAEDecode: 1,
  SaveImage: 0,
};

test("every link points to an existing node and output index", () => {
  for (const direction of ["left", "right", "top", "bottom", { background: "bg.png" }] as const) {
    const { graph, outputNode } = buildIcLightFlow({ ...base, direction });
    assert.ok(graph[outputNode]);
    for (const node of Object.values(graph)) {
      for (const v of Object.values(node.inputs)) {
        if (!Array.isArray(v)) continue;
        const target = graph[v[0]];
        assert.ok(target, `missing node ${v[0]}`);
        assert.ok(v[1] < OUTPUTS[target.class_type]!, `bad output index on ${target.class_type}`);
      }
    }
  }
});

test("each side direction gives its light node, a background image gives a loaded image", () => {
  const pos = (d: "left" | "right" | "top" | "bottom") =>
    buildIcLightFlow({ ...base, direction: d }).graph["8"]!.inputs.light_position;
  assert.equal(pos("left"), "Left Light");
  assert.equal(pos("right"), "Right Light");
  assert.equal(pos("top"), "Top Light");
  assert.equal(pos("bottom"), "Bottom Light");
  const bg = buildIcLightFlow({ ...base, direction: { background: "sky.png" } }).graph;
  assert.equal(bg["8"]!.class_type, "LoadImage");
  assert.equal(bg["8"]!.inputs.image, "sky.png");
  assert.equal(Object.values(bg).some((n) => n.class_type === "LightSource"), false);
});

test("the model list is stable and request values land in the graph", () => {
  const a = buildIcLightFlow(base);
  const b = buildIcLightFlow({ ...base, direction: "top", seed: 1 });
  assert.deepEqual(a.models, [ICLIGHT_CHECKPOINT, ICLIGHT_UNET].sort());
  assert.deepEqual(a.models, b.models);
  assert.equal(a.graph["12"]!.inputs.seed, 7);
  assert.equal(a.graph["12"]!.inputs.steps, 20);
  assert.equal(a.graph["5"]!.inputs.image, "brick.png");
});

test("invalid requests throw clear errors", () => {
  assert.throws(() => buildIcLightFlow({ ...base, texture: "  " }), /texture file name is empty/);
  assert.throws(() => buildIcLightFlow({ ...base, direction: "up" as never }), /unknown light direction "up"/);
  assert.throws(() => buildIcLightFlow({ ...base, direction: { background: "" } }), /background image name is empty/);
  assert.throws(() => buildIcLightFlow({ ...base, width: 510 }), /width must be a multiple of 8/);
  assert.throws(() => buildIcLightFlow({ ...base, height: 0 }), /height must be a positive/);
  assert.throws(() => buildIcLightFlow({ ...base, prompt: "" }), /prompt is empty/);
  assert.throws(() => buildIcLightFlow({ ...base, seed: -1 }), /seed/);
  assert.throws(() => buildIcLightFlow({ ...base, steps: 0 }), /steps/);
});
