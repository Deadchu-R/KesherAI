import assert from "node:assert/strict";
import { test } from "node:test";
import { ComponentUpdates, planPluginUpdates, pluginNeedsUpdate, type PluginProject } from "./component-updates.js";

test("pluginNeedsUpdate: older and unreadable update; missing, same, newer and converted copies do not", () => {
  assert.equal(pluginNeedsUpdate("0.1.30", "0.1.33"), true);
  assert.equal(pluginNeedsUpdate("0.1.9", "0.1.10"), true);
  assert.equal(pluginNeedsUpdate("?", "0.1.33"), true);
  assert.equal(pluginNeedsUpdate(null, "0.1.33"), false);
  assert.equal(pluginNeedsUpdate("0.1.33", "0.1.33"), false);
  assert.equal(pluginNeedsUpdate("0.1.34", "0.1.33"), false);
  assert.equal(pluginNeedsUpdate("0.1.30-ue4.27", "0.1.33"), false);
});

const proj = (name: string, have: string | null, open: boolean | undefined): PluginProject => ({ engine: "godot", name, path: `/p/${name}`, have, latest: "0.1.2", open });

test("planPluginUpdates: only closed editors update; open or unknown wait", () => {
  const plan = planPluginUpdates([proj("a", "0.1.1", false), proj("b", "0.1.1", true), proj("c", "0.1.1", undefined), proj("d", "0.1.2", false), proj("e", null, false)]);
  assert.deepEqual(plan.update.map((p) => p.name), ["a"]);
  assert.deepEqual(plan.waiting.map((p) => p.name), ["b", "c"]);
});

test("ComponentUpdates.runIdle updates and records; view lists registered ones", async () => {
  const c = new ComponentUpdates();
  const done: string[] = [];
  c.register({ engine: "godot", list: async () => [proj("a", "0.1.1", false), proj("b", "0.1.1", true), proj("e", null, false)], update: async (l) => void done.push(...l.map((p) => p.name)) });
  c.register({ engine: "unity", list: async () => [{ ...proj("u", "older", false), engine: "unity" }], update: async () => { throw new Error("locked"); } });
  const rec = await c.runIdle(5);
  assert.deepEqual(done, ["a"]);
  assert.deepEqual(rec, { at: 5, updated: ["godot:a"], waiting: ["godot:b"], failed: ["unity:u"] });
  assert.deepEqual((await c.view()).map((v) => `${v.name}:${v.state}`), ["a:older", "b:waiting-editor", "u:older"]);
});
