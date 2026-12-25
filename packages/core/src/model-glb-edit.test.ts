import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { droppedKeys, GlbWriter, loadGlbInput, pickMeshes, readPlainPrim, saveGlbOutput, type ToolCtx } from "./model-glb-edit.js";
import { glbApi, meshGlb } from "./model-fixture.js";
import type { Gltf } from "./model-subdivide-tool.js";

const positions = [0, 0, 0, 1, 0, 0, 0, 1, 0];

test("readPlainPrim reads a triangle and reports missing or truncated positions", async () => {
  const glb = await glbApi;
  const source = await meshGlb({ positions });
  const sourceBefore = source.slice();
  const parsed = glb.readGlb(source);
  assert.ok(parsed);
  const json = parsed.json as unknown as Gltf;
  const prim = json.meshes![0]!.primitives![0]!;
  const before = parsed.bin.slice();

  assert.deepEqual(readPlainPrim(json, parsed.bin, prim), { positions: new Float32Array(positions), index: null });
  assert.equal(readPlainPrim({}, new Uint8Array(), {}), "an accessor is missing");
  const truncated = parsed.bin.subarray(0, parsed.bin.length - 1);
  assert.equal(readPlainPrim(json, truncated, prim), "an accessor runs past the file");
  assert.equal(readPlainPrim(json, parsed.bin, { ...prim, mode: 1 }), "not a triangle mesh");
  assert.deepEqual(parsed.bin, before);
  assert.deepEqual(source, sourceBefore);
});

test("pickMeshes selects referenced meshes by node or mesh name and deduplicates them", () => {
  const json: Gltf = {
    meshes: [{ name: "Triangle" }, { name: "Unused" }, { name: "Square" }],
    nodes: [{ name: "First", mesh: 0 }, { name: "Copy", mesh: 0 }, { name: "Second", mesh: 2 }, { name: "Group" }],
  };
  assert.deepEqual(pickMeshes(json, ""), new Set([0, 2]));
  assert.deepEqual(pickMeshes(json, "Copy"), new Set([0]));
  assert.deepEqual(pickMeshes(json, "Square"), new Set([2]));
  assert.deepEqual(pickMeshes(json, "Unused"), new Set());
  assert.deepEqual(pickMeshes(json, "Group"), new Set());
  assert.deepEqual(pickMeshes({}), new Set());
});

test("droppedKeys reports only attributes the writer discards", () => {
  assert.deepEqual(droppedKeys({ attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2, COLOR_0: 3, TEXCOORD_1: 4 } }), ["COLOR_0", "TEXCOORD_1"]);
  assert.deepEqual(droppedKeys({ attributes: {} }), []);
  assert.deepEqual(droppedKeys({}), []);
});

test("GlbWriter appends an indexed primitive and preserves the original binary chunk", async () => {
  const glb = await glbApi;
  const source = glb.readGlb(await meshGlb({ positions }));
  assert.ok(source);
  const json = source.json as unknown as Gltf;
  const prim = json.meshes![0]!.primitives![0]!;
  const before = source.bin.slice();
  const mesh = {
    positions: new Float32Array([-2, 0, 1, 3, 0, 1, 0, 4, 1]),
    index: new Uint32Array([0, 2, 1]),
    normals: new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1]),
    uv: new Float32Array([0, 0, 1, 0, 0, 1]),
  };
  const meshBefore = structuredClone(mesh);
  const writer = new GlbWriter(json, source.bin);
  writer.setPrim(prim, mesh);
  const result = glb.readGlb(writer.finish(glb));
  assert.ok(result);
  const written = result.json as unknown as Gltf;
  const writtenPrim = written.meshes![0]!.primitives![0]!;

  assert.deepEqual(writtenPrim, { attributes: { POSITION: 1, NORMAL: 2, TEXCOORD_0: 3 }, indices: 4 });
  assert.deepEqual(written.accessors?.[1], { bufferView: 1, componentType: 5126, count: 3, type: "VEC3", min: [-2, 0, 1], max: [3, 4, 1] });
  assert.deepEqual(written.buffers, [{ byteLength: 144 }]);
  assert.equal(result.bin.length, 144);
  assert.deepEqual(readPlainPrim(written, result.bin, writtenPrim), meshBefore);
  assert.deepEqual(result.bin.subarray(0, before.length), before);
  assert.deepEqual(source.bin, before);
  assert.deepEqual(mesh, meshBefore);
});

test("GlbWriter aligns successive buffer views when starting with an empty chunk", async () => {
  const glb = await glbApi;
  const json: Gltf & { asset: { version: string } } = { asset: { version: "2.0" } };
  const tail = Uint8Array.of(10, 20, 30);
  const writer = new GlbWriter(json, new Uint8Array());
  assert.equal(writer.push(tail, 34963, 5121, 3, "SCALAR"), 0);
  assert.equal(writer.push(Uint8Array.of(40), 34963, 5121, 1, "SCALAR"), 1);

  const result = glb.readGlb(writer.finish(glb));
  assert.ok(result);
  const written = result.json as unknown as Gltf;
  assert.deepEqual(written.bufferViews, [
    { buffer: 0, byteOffset: 0, byteLength: 3, target: 34963 },
    { buffer: 0, byteOffset: 4, byteLength: 1, target: 34963 },
  ]);
  assert.deepEqual(result.bin, Uint8Array.of(10, 20, 30, 0, 40, 0, 0, 0));
  assert.deepEqual(tail, Uint8Array.of(10, 20, 30));
});

test("loadGlbInput and saveGlbOutput copy bytes without parsing or overwriting the original", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "model-glb-edit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ctx = { workspace: dir } as ToolCtx;
  const missing = { output: "Could not find missing.glb in this chat's folder." };
  assert.deepEqual(await loadGlbInput(ctx, {}, "Edit"), { output: "Edit needs a .glb file in this chat's folder." });
  assert.deepEqual(await loadGlbInput(ctx, { glb: "missing.glb" }, "Edit"), missing);

  const source = await meshGlb({ positions });
  const fixtures = [
    { file: "triangle", bytes: source },
    { file: "empty", bytes: new Uint8Array() },
    { file: "cut-off", bytes: source.slice(0, -1) },
  ];
  for (const { file, bytes } of fixtures) {
    const rel = `${file}.glb`;
    const path = join(dir, rel);
    await writeFile(path, bytes);
    const loaded = await loadGlbInput(ctx, { glb: rel }, "Edit");
    assert.ok("bytes" in loaded);
    assert.equal(loaded.rel, rel);
    assert.deepEqual(loaded.bytes, bytes);

    const edited = `${file}.edited.glb`;
    assert.deepEqual(await saveGlbOutput(ctx, {}, loaded, ".edited.glb", loaded.bytes), { rel: edited });
    assert.deepEqual(await saveGlbOutput(ctx, { out: rel }, loaded, ".edited.glb", Uint8Array.of(255)), {
      output: "Could not write the new file there (it must be a new .glb inside this chat's folder).",
    });
    assert.deepEqual(await readFile(join(dir, edited)), Buffer.from(bytes));
    assert.deepEqual(await readFile(path), Buffer.from(bytes));
    assert.deepEqual(loaded.bytes, bytes);
  }
});
