import { test } from "node:test";
import assert from "node:assert/strict";
import { pluginUpdateText, pluginUpdateTools } from "./plugin-update-tool.js";

test("text says whether updates are on, the last pass and what waits", () => {
  const off = pluginUpdateText({ autoUpdate: false, autoUpdateHours: 24 }, undefined, []);
  assert.match(off, /off/);
  assert.match(off, /No pass has run/);
  const on = pluginUpdateText({ autoUpdate: true, autoUpdateHours: 6 }, { at: 1, refreshed: [], updated: ["a"], failed: [{ name: "b", reason: "x" }] }, ["c", "d"]);
  assert.match(on, /every 6 h/);
  assert.match(on, /1 updated, 1 failed/);
  assert.match(on, /Newer version waiting: c, d/);
});

test("the tool opens the plugin-updates surface and lists each waiting plugin once", async () => {
  const [tool] = pluginUpdateTools({
    settings: () => ({ autoUpdate: true, autoUpdateHours: 24 }),
    last: () => undefined,
    marketplaces: async () => [{ plugins: [{ name: "a", installed: true, update: true }, { name: "b", installed: false, update: true }] }, { plugins: [{ name: "a", installed: true, update: true }] }],
    now: () => 9,
  });
  const r = (await tool!.run({}, {} as never)) as { output: string; surface: unknown };
  assert.deepEqual(r.surface, { kind: "plugin-updates", data: { at: 9 } });
  assert.match(r.output, /waiting: a\./);
  assert.equal(tool!.spec.name, "plugin_update_status");
});
