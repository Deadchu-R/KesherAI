import { test } from "node:test";
import assert from "node:assert/strict";
import { parseWorkspace, workspaceFromResult } from "./workspace-surface.js";

const data = { engine: "unity", name: "DungeonKeep", path: "D:/Games/DungeonKeep" };

test("the data is read from an object or JSON text, and anything wrong gives nothing", () => {
  assert.deepEqual(parseWorkspace(data), data);
  assert.deepEqual(parseWorkspace(JSON.stringify(data)), data);
  assert.equal(parseWorkspace({ ...data, engine: "cry" }), undefined);
  assert.equal(parseWorkspace({ ...data, name: "" }), undefined);
  assert.equal(parseWorkspace("{nope"), undefined);
  assert.equal(parseWorkspace(null), undefined);
  assert.equal(parseWorkspace({ ...data, name: "x".repeat(500) })?.name.length, 120);
});

test("only a successful game_workspace step makes an item", () => {
  const extra = { surface: { kind: "engine-workspace", data } };
  const it = workspaceFromResult("game_workspace", true, extra);
  assert.equal(it?.kind, "engine-workspace");
  assert.equal(it?.title, "DungeonKeep");
  assert.equal(workspaceFromResult("game_workspace", false, extra), undefined);
  assert.equal(workspaceFromResult("game_find", true, extra), undefined);
  assert.equal(workspaceFromResult("game_workspace", true, { surface: { kind: "other", data } }), undefined);
});
