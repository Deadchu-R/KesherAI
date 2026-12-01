import { test } from "node:test";
import assert from "node:assert/strict";
import { GODOT_EDIT_OPS, godotTools } from "./godot-tools.js";
import type { GodotBridge } from "./godot-bridge.js";

test("godot_edit sends GridMap, resource and navmesh ops to the bridge and refuses unknown ones", async () => {
  const sent: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  const bridge = { request: async (cmd: string, args: Record<string, unknown>) => { sent.push({ cmd, args }); return { ok: true }; } } as unknown as GodotBridge;
  const edit = godotTools(bridge, async () => "a").find((t) => t.spec.name === "godot_edit")!;
  const out = await edit.run({ ops: [
    { op: "set_cells", path: "Grid", cells: [[0, 0, 0, 1]] },
    { op: "new_resource", path: "Fx", property: "process_material", type: "ParticleProcessMaterial", props: { gravity: "Vector3(0, -9, 0)" } },
    { op: "bake_navmesh", path: "Nav" },
    { op: "rm_rf", path: "x" },
  ] }, {} as never);
  assert.deepEqual(sent.map((s) => s.cmd), ["set_cells", "new_resource", "bake_navmesh"]);
  assert.ok(!("op" in sent[0]!.args));
  assert.match(out.output, /✗ rm_rf: unknown op/);
  for (const op of ["set_cells", "new_resource", "bake_navmesh"]) assert.ok(GODOT_EDIT_OPS.includes(op));
});

test("godot_capture refuses a bad scene path and reports a missing Godot", async () => {
  const bridge = { findGodot: async () => [] } as unknown as GodotBridge;
  const cap = godotTools(bridge, async () => "a").find((t) => t.spec.name === "godot_capture")!;
  const r = await cap.run({ project: "/p", scene: "res://a.tscn" }, {} as never);
  assert.equal(r.isError, true);
  assert.match(r.output, /No Godot 4/);
});
