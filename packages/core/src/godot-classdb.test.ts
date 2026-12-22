import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultClassDbCachePath, loadClassDbCache, pruneClassDb, refreshClassDbCache, saveClassDbCache, type RawGodotClass } from "./godot-classdb.js";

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
    assert.equal(JSON.parse(text).version, 1);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test("defaultClassDbCachePath places the cache under the data dir", () => {
  assert.equal(defaultClassDbCachePath("/data").replace(/\\/g, "/"), "/data/godot/classdb-cache.json");
});

test("refresh writes the reflected editor properties and retains the previous cache on failure", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-classdb-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const cachePath = defaultClassDbCachePath(dir);
  await refreshClassDbCache("godot", cachePath, async (exe, args) => {
    assert.equal(exe, "godot");
    assert.deepEqual(args, ["--headless", "--path", args[2], "--script", "res://dump.gd"]);
    const script = await readFile(join(args[2]!, "dump.gd"), "utf8");
    assert.match(script, /PROPERTY_USAGE_EDITOR.*PROPERTY_USAGE_INTERNAL/);
    await writeFile(join(args[2]!, "classdb.json"), JSON.stringify({
      godotVersion: "4.4.stable.official",
      classes: {
        Node: { instantiable: true },
        CharacterBody3D: { inherits: "Node", instantiable: true, properties: [{ name: "floor_snap_length", type: "float" }, { name: "_internal", type: "bool" }] },
      },
    }));
    return { code: 0, out: "", timedOut: false };
  });
  const cache = await loadClassDbCache(cachePath);
  assert.equal(cache?.godotVersion, "4.4.stable.official");
  assert.deepEqual(cache?.classes.CharacterBody3D?.properties, [{ name: "floor_snap_length", type: "float" }]);
  await assert.rejects(refreshClassDbCache("godot", cachePath, async () => ({ code: 1, out: "", timedOut: false })));
  assert.deepEqual(await loadClassDbCache(cachePath), cache);
});
