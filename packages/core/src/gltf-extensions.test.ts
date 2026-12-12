import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { inspectGltfExtensions } from "../../../plugins/model-editor/ui/gltf-extensions.js";

/** Builds a minimal valid GLB 2 with the given extensionsUsed / extensionsRequired arrays. */
function makeGlb(used?: string[], required?: string[]): Uint8Array {
  const json: Record<string, unknown> = { asset: { version: "2.0" } };
  if (used) json.extensionsUsed = used;
  if (required) json.extensionsRequired = required;
  const enc = new TextEncoder();
  const jBytes = enc.encode(JSON.stringify(json));
  const jLen = (jBytes.length + 3) & ~3;
  const total = 12 + 8 + jLen;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46546c67, true); // magic
  dv.setUint32(4, 2, true); // version
  dv.setUint32(8, total, true); // length
  dv.setUint32(12, jLen, true);
  dv.setUint32(16, 0x4e4f534a, true); // JSON chunk type
  out.fill(0x20, 20, 20 + jLen);
  out.set(jBytes, 20);
  return out;
}

test("inspectGltfExtensions: plain GLB with no extensions", () => {
  const glb = makeGlb();
  const r = inspectGltfExtensions(glb);
  assert.deepStrictEqual(r.used, []);
  assert.deepStrictEqual(r.required, []);
  assert.deepStrictEqual(r.needs, []);
  assert.deepStrictEqual(r.unsupported, []);
});

test("inspectGltfExtensions: Draco required", () => {
  const glb = makeGlb(["KHR_draco_mesh_compression"], ["KHR_draco_mesh_compression"]);
  const r = inspectGltfExtensions(glb);
  assert.ok(r.required.includes("KHR_draco_mesh_compression"));
  assert.ok(r.needs.includes("draco"));
  assert.deepStrictEqual(r.unsupported, []);
});

test("inspectGltfExtensions: meshopt required", () => {
  const glb = makeGlb(["EXT_meshopt_compression"], ["EXT_meshopt_compression"]);
  const r = inspectGltfExtensions(glb);
  assert.ok(r.needs.includes("meshopt"));
});

test("inspectGltfExtensions: KTX2 required", () => {
  const glb = makeGlb(["KHR_texture_basisu"], ["KHR_texture_basisu"]);
  const r = inspectGltfExtensions(glb);
  assert.ok(r.needs.includes("ktx2"));
});

test("inspectGltfExtensions: extension only used but not required does not need decoder", () => {
  const glb = makeGlb(["KHR_draco_mesh_compression"], undefined);
  const r = inspectGltfExtensions(glb);
  assert.deepStrictEqual(r.used, ["KHR_draco_mesh_compression"]);
  assert.deepStrictEqual(r.required, []);
  assert.deepStrictEqual(r.needs, []);
});

test("inspectGltfExtensions: unsupported required extension", () => {
  const glb = makeGlb(["KHR_unknown_ext"], ["KHR_unknown_ext"]);
  const r = inspectGltfExtensions(glb);
  assert.deepStrictEqual(r.unsupported, ["KHR_unknown_ext"]);
  assert.deepStrictEqual(r.needs, []);
});

test("inspectGltfExtensions: broken input returns empty result", () => {
  assert.deepStrictEqual(inspectGltfExtensions(new Uint8Array([1, 2, 3])).needs, []);
  assert.deepStrictEqual(inspectGltfExtensions("not json").needs, []);
  assert.deepStrictEqual(inspectGltfExtensions(null as unknown).needs, []);
  assert.deepStrictEqual(inspectGltfExtensions(undefined as unknown).needs, []);
});

test("inspectGltfExtensions: accepts parsed JSON object", () => {
  const r = inspectGltfExtensions({ extensionsRequired: ["EXT_meshopt_compression"] });
  assert.ok(r.needs.includes("meshopt"));
});