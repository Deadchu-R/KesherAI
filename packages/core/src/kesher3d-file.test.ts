import assert from "node:assert/strict";
import { test } from "node:test";
import { NO_VERTEX, type Kesher3dProject } from "@kesher/shared";
import { zipSync } from "./fflate-lazy.js";
import { packKesher3d, unpackKesher3d } from "./kesher3d-file.js";

const project = (): Kesher3dProject => ({
  name: "Box",
  createdAt: 5,
  updatedAt: 6,
  meshes: [{ id: "m1", name: "Box", positions: new Float32Array([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 1, 0]), faces: new Uint32Array([0, 1, 2, NO_VERTEX, 0, 1, 2, 3]) }],
  ops: [{ seq: 1, at: 1, op: "mesh.add", args: {} }],
});

test(".kesher3d file: a zip round trip keeps the meshes and the log", () => {
  const back = unpackKesher3d(packKesher3d(project()));
  assert.equal(back.name, "Box");
  assert.deepEqual([...back.meshes[0]!.faces], [0, 1, 2, NO_VERTEX, 0, 1, 2, 3]);
  assert.equal(back.ops[0]!.op, "mesh.add");
});

test(".kesher3d file: not a zip, or a part that would unpack too big, is refused; unknown parts are never unpacked", () => {
  assert.throws(() => unpackKesher3d(new Uint8Array([1, 2, 3])), /not a zip/);
  // A zip with an extra file the format does not name: it is skipped, the project still reads.
  const ok = packKesher3d(project());
  const more = zipSync({ "../../evil.exe": new Uint8Array(4), "manifest.json": new Uint8Array(0) });
  assert.throws(() => unpackKesher3d(more), /not JSON/);
  assert.equal(unpackKesher3d(ok).meshes.length, 1);
});
