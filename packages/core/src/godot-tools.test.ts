import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classInfoText, GODOT_EDIT_OPS, godotTools } from "./godot-tools.js";
import type { GodotBridge } from "./godot-bridge.js";
import { addClassInfo, loadClassDbCache, saveClassDbCache } from "./godot-classdb.js";

/** A cache path in a fresh temp folder, so tests never touch the real data folder. */
async function tempCache(): Promise<{ path: string; done: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-godot-tools-"));
  return { path: join(dir, "godot", "classdb-cache.json"), done: () => rm(dir, { recursive: true, force: true }) };
}

test("godot_node_synthesize uses classdb-cache.json, asks the editor on a miss and remembers it (CharacterBody3D setup)", async () => {
  const c = await tempCache();
  try {
    let cache = addClassInfo(undefined, { class: "CharacterBody3D", inherits: ["PhysicsBody3D"], properties: [{ name: "velocity", type: "Vector3" }] });
    cache = addClassInfo(cache, { class: "PhysicsBody3D", inherits: ["CollisionObject3D"], instantiable: false });
    await saveClassDbCache(c.path, cache);
    const asked: string[] = [];
    const bridge = {
      request: async (cmd: string, args: Record<string, unknown>) => {
        if (cmd !== "class_info") return { ok: true };
        asked.push(String(args.class));
        if (args.class === "Nope3D") throw new Error("Unknown class: Nope3D");
        if (args.class === "Shape3D") return { class: "Shape3D", inherits: ["Resource"], instantiable: false, properties: [], methods: [], signals: [] };
        return { class: String(args.class), inherits: ["Node3D"], properties: [], methods: [], signals: [] };
      },
    } as unknown as GodotBridge;
    const tool = godotTools(bridge, async () => "a", c.path).find((t) => t.spec.name === "godot_node_synthesize")!;
    const player = { name: "Player", type: "CharacterBody3D", properties: { velocity: "Vector3(0, 0, 0)" }, children: [{ name: "Shape", type: "CollisionShape3D" }, { name: "Mesh", type: "MeshInstance3D" }] };
    const ok = await tool.run({ nodes: [player] }, {} as never);
    assert.ok(!ok.isError, ok.output);
    assert.match(ok.output, /Preview \(4 ops\)/);
    assert.deepEqual(asked.sort(), ["CollisionShape3D", "MeshInstance3D"], "a cached class is not asked again");
    const saved = await loadClassDbCache(c.path);
    assert.ok(saved?.classes.CollisionShape3D && saved.classes.MeshInstance3D && saved.classes.CharacterBody3D);
    asked.length = 0;
    assert.ok(!(await tool.run({ nodes: [player] }, {} as never)).isError);
    assert.deepEqual(asked, [], "the second run is answered from the cache");
    const abstract = await tool.run({ nodes: [{ name: "B", type: "PhysicsBody3D" }] }, {} as never);
    assert.match(abstract.output, /not instantiable: PhysicsBody3D/);
    // A live answer from addon 0.1.5+ that says abstract is refused now and remembered as abstract.
    const live = await tool.run({ nodes: [{ name: "S", type: "Shape3D" }] }, {} as never);
    assert.match(live.output, /not instantiable: Shape3D/);
    assert.equal((await loadClassDbCache(c.path))?.classes.Shape3D?.instantiable, false);
    const unknown = await tool.run({ nodes: [{ name: "N", type: "Nope3D" }], apply: true }, {} as never);
    assert.match(unknown.output, /Unknown classes: Nope3D/);
  } finally {
    await c.done();
  }
});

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
  const c = await tempCache();
  const tool = godotTools(bridge, async () => "a", c.path).find((t) => t.spec.name === "godot_class_info")!;
  assert.equal(tool.risk, "read");
  const r = await tool.run({ class: "CharacterBody3D", filter: "move" }, {} as never);
  assert.equal(await loadClassDbCache(c.path), undefined, "a filtered answer is not cached");
  await tool.run({ class: "CharacterBody3D" }, {} as never);
  assert.equal((await loadClassDbCache(c.path))?.classes.CharacterBody3D?.inherits, "PhysicsBody3D", "a whole answer is cached");
  await c.done();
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
  const c = await tempCache();
  const tool = godotTools(bridge, async () => "a", c.path).find((t) => t.spec.name === "godot_node_synthesize")!;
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
  // The preview filled the cache, so Node3D (not cached yet) is first looked up, then added.
  const edits = sent.filter((s) => s.cmd !== "class_info");
  assert.equal(edits[0]?.cmd, "add");
  assert.deepEqual(edits[0]?.args, { parent: "Root", type: "Node3D", name: "A" });
  await c.done();
});
