import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classInfoText, GODOT_EDIT_OPS, godotTools } from "./godot-tools.js";
import type { GodotBridge } from "./godot-bridge.js";
import { defaultClassDbCachePath, pruneClassDb, saveClassDbCache } from "./godot-classdb.js";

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

test("cached CharacterBody3D lookup and synthesis validate the tree before sending edits", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-godot-tools-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cachePath = defaultClassDbCachePath(dir);
  await saveClassDbCache(cachePath, pruneClassDb({
    Node: { instantiable: true },
    Node3D: { inherits: "Node", instantiable: true, properties: [{ name: "position", type: "Vector3" }] },
    PhysicsBody3D: { inherits: "Node3D" },
    CharacterBody3D: { inherits: "PhysicsBody3D", instantiable: true, properties: [{ name: "floor_snap_length", type: "float" }] },
    CollisionShape3D: { inherits: "Node3D", instantiable: true, properties: [{ name: "shape", type: "Object" }] },
    CapsuleShape3D: { inherits: "Resource", instantiable: true },
    Resource: { instantiable: true },
  }, "4.4.stable.official"));
  const sent: Array<{ cmd: string; args: Record<string, unknown> }> = [];
  let engine: string | undefined;
  const bridge = {
    classDbCachePath: cachePath,
    status: () => ({ connected: !!engine, editor: engine ? { engine } : undefined }),
    request: async (cmd: string, args: Record<string, unknown>) => {
      sent.push({ cmd, args });
      if (cmd === "class_info") return { class: args.class, inherits: ["Node"], properties: [], methods: [], signals: [] };
      if (cmd === "add") return { path: args.parent ? `${args.parent}/${args.name}` : `${args.name}2` };
      return { ok: true };
    },
  } as unknown as GodotBridge;
  const tools = godotTools(bridge, async () => "a");
  const lookup = tools.find((t) => t.spec.name === "godot_class_info")!;
  const tool = tools.find((t) => t.spec.name === "godot_node_synthesize")!;
  const ctx = {} as never;
  const info = await lookup.run({ class: "CharacterBody3D", inherited: true, filter: "position" }, ctx);
  assert.match(info.output, /CharacterBody3D < PhysicsBody3D < Node3D < Node/);
  assert.match(info.output, /position: Vector3/);
  assert.doesNotMatch(info.output, /floor_snap_length/);
  for (const node of [
    null,
    { name: "../evil", type: "Node3D" },
    { name: "Body", type: "CharacterBody3D", children: {} },
    { name: "Abstract", type: "PhysicsBody3D" },
    { name: "Resource", type: "CapsuleShape3D" },
    { name: "Body", type: "CharacterBody3D", properties: { floor_snap_length: "bad" } },
    { name: "Body", type: "CharacterBody3D", properties: { position: "Vector3(1, nope, 2)" } },
    { name: "Body", type: "CharacterBody3D", properties: { absent: 1 } },
  ]) {
    assert.equal((await tool.run({ nodes: [node], apply: true }, ctx)).isError, true);
  }
  const nodes = [{
    name: "Player", type: "CharacterBody3D", properties: { position: "Vector3(0,1,0)", floor_snap_length: 0.25 },
    children: [{ name: "Collision", type: "CollisionShape3D", properties: { shape: "res://capsule.tres" } }],
  }];
  const preview = await tool.run({ nodes }, ctx);
  assert.match(preview.output, /Preview \(5 ops\)/);
  assert.deepEqual(sent, []);

  engine = "4.4.stable.official";
  assert.equal((await tool.run({ nodes, apply: true }, ctx)).isError, undefined);
  assert.deepEqual(sent.map((s) => s.cmd), ["add", "set", "set", "add", "set"]);
  assert.deepEqual(sent[3]?.args, { parent: "Player2", type: "CollisionShape3D", name: "Collision" });
  assert.deepEqual(sent[4]?.args, { path: "Player2/Collision", property: "shape", value: "res://capsule.tres" });

  engine = "4.5.stable.official";
  sent.length = 0;
  assert.equal((await tool.run({ nodes: [{ name: "Custom", type: "CustomNode" }] }, ctx)).isError, undefined);
  assert.deepEqual(sent, [{ cmd: "class_info", args: { class: "CustomNode", inherited: true } }]);
});
