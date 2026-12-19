import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addClassInfo, defaultClassDbCachePath, loadClassDbCache, pruneClassDb, saveClassDbCache, type RawGodotClass } from "./godot-classdb.js";

test("addClassInfo adds one live class_info answer and keeps the cache's other classes", () => {
  const first = addClassInfo(undefined, { class: "Node3D", inherits: ["Node", "Object"], properties: [{ name: "position", type: "Vector3" }], methods: [{ name: "_ready", args: [], returns: "Nil" }], signals: ["visibility_changed"] }, "4.3");
  assert.equal(first.version, 1);
  assert.deepEqual(first.classes.Node3D, { name: "Node3D", inherits: "Node", instantiable: true, properties: [{ name: "position", type: "Vector3" }], methods: [], signals: ["visibility_changed"] });
  const second = addClassInfo(first, { class: "PhysicsBody3D", inherits: ["CollisionObject3D"], instantiable: false });
  assert.equal(second.godotVersion, "4.3");
  assert.ok(second.classes.Node3D);
  assert.equal(second.classes.PhysicsBody3D?.instantiable, false);
  assert.ok(!first.classes.PhysicsBody3D, "the input cache is not changed");
});

test("saveClassDbCache makes the godot folder when it is missing", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "kesher-godot-cdb-"));
  try {
    const path = defaultClassDbCachePath(tmp);
    await saveClassDbCache(path, addClassInfo(undefined, { class: "Node" }));
    assert.ok((await loadClassDbCache(path))?.classes.Node);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("pruneClassDb keeps instantiable classes and their ancestors, drops internal ones", () => {
  const raw: Record<string, RawGodotClass> = {
    Object: { inherits: "", instantiable: false, properties: [], methods: [], signals: [] },
    Node: { inherits: "Object", instantiable: true, properties: [{ name: "name", type: "String" }], methods: [], signals: [] },
    Node3D: { inherits: "Node", instantiable: true, properties: [{ name: "position", type: "Vector3" }], methods: [], signals: [] },
    CharacterBody3D: {
      inherits: "Node3D",
      instantiable: true,
      properties: [{ name: "velocity", type: "Vector3" }],
      methods: [{ name: "move_and_slide", args: [], returns: "bool" }],
      signals: [],
    },
    _InternalHelper: { inherits: "Object", instantiable: false, properties: [{ name: "x", type: "int" }], methods: [], signals: [] },
  };
  const cache = pruneClassDb(raw, "4.3.0");
  assert.equal(cache.version, 1);
  assert.equal(cache.godotVersion, "4.3.0");
  assert.ok(cache.classes.CharacterBody3D);
  assert.ok(cache.classes.Node3D);
  assert.ok(cache.classes.Node);
  assert.ok(!cache.classes._InternalHelper, "non-instantiable internal class without instantiable descendants is dropped");
  assert.equal(cache.classes.CharacterBody3D.instantiable, true);
  assert.equal(cache.classes.Node.instantiable, true);
  assert.deepEqual(cache.classes.CharacterBody3D.properties, [{ name: "velocity", type: "Vector3" }]);
  assert.deepEqual(cache.classes.CharacterBody3D.methods, [{ name: "move_and_slide", args: [], returns: "bool" }]);
});

test("loadClassDbCache returns undefined for missing or version-mismatched files", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "kesher-godot-cdb-"));
  try {
    assert.equal(await loadClassDbCache(join(tmp, "missing.json")), undefined);
    await saveClassDbCache(join(tmp, "old.json"), { version: 0 as never, generatedAt: "", classes: {} });
    assert.equal(await loadClassDbCache(join(tmp, "old.json")), undefined);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("saveClassDbCache + loadClassDbCache round-trips the pruned cache", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "kesher-godot-cdb-"));
  try {
    const path = join(tmp, "classdb-cache.json");
    const cache = pruneClassDb({
      Node: { inherits: "", instantiable: true, properties: [{ name: "name", type: "String" }], methods: [], signals: [] },
    });
    await saveClassDbCache(path, cache);
    const loaded = await loadClassDbCache(path);
    assert.ok(loaded);
    assert.equal(loaded.version, 1);
    assert.ok(loaded.classes.Node);
    const text = await readFile(path, "utf8");
    assert.ok(text.includes("\"version\": 1"));
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("defaultClassDbCachePath places the cache under the data dir", () => {
  assert.equal(defaultClassDbCachePath("/data").replace(/\\/g, "/"), "/data/godot/classdb-cache.json");
});