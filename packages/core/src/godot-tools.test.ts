import { test } from "node:test";
import assert from "node:assert/strict";
import { classInfoText, GODOT_EDIT_OPS, godotTools } from "./godot-tools.js";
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

test("godot_class_info asks the bridge's ClassDB, reads short lines, refuses a bad name and names an old addon", async () => {
  const sent: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  let old = false;
  const bridge = {
    request: async (cmd: string, args: Record<string, unknown>) => {
      sent.push({ cmd, args });
      if (old) throw new Error("Unknown command class_info");
      return { class: "CharacterBody3D", inherits: ["PhysicsBody3D", "Node3D", "Node"], properties: [{ name: "velocity", type: "Vector3" }], methods: [{ name: "move_and_slide", args: [], returns: "bool" }, { name: "apply_floor_snap", args: [], returns: "Nil" }], signals: [] };
    },
  } as unknown as GodotBridge;
  const tool = godotTools(bridge, async () => "a").find((t) => t.spec.name === "godot_class_info")!;
  assert.equal(tool.risk, "read");
  const r = await tool.run({ class: "CharacterBody3D", filter: "move" }, {} as never);
  assert.deepEqual(sent[0], { cmd: "class_info", args: { class: "CharacterBody3D", filter: "move", inherited: false } });
  assert.match(r.output, /^CharacterBody3D < PhysicsBody3D < Node3D < Node/);
  assert.match(r.output, /velocity: Vector3/);
  assert.match(r.output, /move_and_slide\(\) -> bool/);
  assert.match(r.output, /apply_floor_snap\(\)$/m);
  assert.equal((await tool.run({ class: "rm -rf /" }, {} as never)).isError, true);
  old = true;
  const o = await tool.run({ class: "Node" }, {} as never);
  assert.equal(o.isError, true);
  assert.match(o.output, /godot_connect/);
  assert.match(classInfoText({ class: "X", inherits: [], properties: [], methods: [], signals: [] }), /No members match/);
});

test("godot_node_synthesize validates names and classes, previews ops, and applies when asked", async () => {
  const sent: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  const bridge = {
    request: async (cmd: string, args: Record<string, unknown>) => {
      sent.push({ cmd, args });
      if (cmd === "class_info") return { class: String(args.class), inherits: [], properties: [], methods: [], signals: [] };
      return { ok: true };
    },
  } as unknown as GodotBridge;
  const tool = godotTools(bridge, async () => "a").find((t) => t.spec.name === "godot_node_synthesize")!;
  // Bad name rejected.
  const bad = await tool.run({ nodes: [{ name: "../evil", type: "Node3D" }] }, {} as never);
  assert.equal(bad.isError, true);
  assert.match(bad.output, /invalid node name/);
  // Preview without apply returns ops but sends no add/set commands.
  sent.length = 0;
  const preview = await tool.run({ parent: "", nodes: [{ name: "Player", type: "CharacterBody3D", properties: { velocity: "Vector3(0,0,0)" }, children: [{ name: "Mesh", type: "MeshInstance3D" }] }] }, {} as never);
  assert.ok(!preview.isError);
  assert.match(preview.output, /Preview \(3 ops\)/);
  assert.equal(sent.filter((s) => s.cmd === "add" || s.cmd === "set").length, 0);
  // Apply sends add + set ops in order.
  sent.length = 0;
  const applied = await tool.run({ parent: "Root", nodes: [{ name: "A", type: "Node3D" }], apply: true }, {} as never);
  assert.ok(!applied.isError);
  assert.equal(sent[0]?.cmd, "add");
  assert.deepEqual(sent[0]?.args, { parent: "Root", type: "Node3D", name: "A" });
});
