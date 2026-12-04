import { test } from "node:test";
import assert from "node:assert/strict";
import type { GameProject } from "./game-projects.js";
import { gameWorkspaceTool, pickProject } from "./game-workspace-tool.js";

const all: GameProject[] = [
  { kind: "unity", name: "DungeonKeep", path: "D:/Games/DungeonKeep" },
  { kind: "godot", name: "Platformer", path: "D:/Games/Platformer" },
];

test("a project is picked by name or folder, else the one in use, else the only one", () => {
  assert.deepEqual(pickProject(all, "platformer"), { project: all[1] });
  assert.deepEqual(pickProject(all, "d:/games/dungeonkeep"), { project: all[0] });
  assert.deepEqual(pickProject(all, "", "D:/Games/DungeonKeep/Assets"), { project: all[0] });
  assert.deepEqual(pickProject([all[1]!], ""), { project: all[1] });
  assert.match((pickProject(all, "") as { error: string }).error, /Which project\? DungeonKeep \(unity\), Platformer \(godot\)/);
  assert.match((pickProject(all, "nope") as { error: string }).error, /No project named "nope"/);
  assert.match((pickProject([], "") as { error: string }).error, /No Unity/);
});

test("game_workspace is read only and returns the card's data", async () => {
  const tool = gameWorkspaceTool(async () => all, () => undefined);
  assert.equal(tool.risk, "read");
  const ok = (await tool.run({ project: "DungeonKeep" }, {} as never)) as { surface: { kind: string; data: unknown } };
  assert.equal(ok.surface.kind, "engine-workspace");
  assert.deepEqual(ok.surface.data, { engine: "unity", name: "DungeonKeep", path: "D:/Games/DungeonKeep" });
  const bad = (await tool.run({}, {} as never)) as { isError?: boolean; surface?: unknown };
  assert.equal(bad.isError, true);
  assert.equal(bad.surface, undefined);
});
