import { test } from "node:test";
import assert from "node:assert/strict";
import { graphPage, inPane, liveIntervalMs, nextWorkspaceTab, workspaceChatLine } from "./workspace-line.js";

test("the chat line names the engine, project, folder and pane, and strips brackets and line breaks", () => {
  assert.equal(workspaceChatLine("godot", "My [Game]\n", "D:/Games/My", "view"), "[Godot project: My Game — D:/Games/My; workspace pane: view] ");
});

test("tabs wrap around both ways", () => {
  assert.equal(nextWorkspaceTab("code", 1), "scene");
  assert.equal(nextWorkspaceTab("scene", -1), "code");
  assert.equal(nextWorkspaceTab("view", 1), "console");
  assert.equal(nextWorkspaceTab("scene", 1), "view");
});

test("the live view slows down on a phone and backs off after failures, never past 8 s", () => {
  assert.ok(liveIntervalMs(true) > liveIntervalMs(false));
  assert.equal(liveIntervalMs(false, 1), 1400);
  assert.equal(liveIntervalMs(true, 9), 8000);
});

test("panes pick files by extension (Unity), header class (Unreal) and file name (Godot)", () => {
  assert.ok(inPane("unity", "materials", { path: "Assets/Wall.mat" }));
  assert.ok(!inPane("unity", "materials", { path: "Assets/Wall.prefab" }));
  assert.ok(inPane("unity", "animation", { path: "Assets/Run.anim" }) && inPane("unity", "animation", { path: "Assets/Hero.controller" }));
  assert.ok(inPane("unreal", "materials", { path: "Content/M_Wall.uasset", kind: "material instance" }));
  assert.ok(!inPane("unreal", "materials", { path: "Content/BP_Door.uasset", kind: "Blueprint" }));
  assert.ok(inPane("unreal", "animation", { path: "Content/A.uasset", kind: "anim montage" }));
  assert.ok(inPane("godot", "materials", { path: "res/stone_material.tres" }));
  assert.ok(!inPane("godot", "materials", { path: "res/level.tscn" }));
  assert.ok(inPane("godot", "animation", { path: "anims/walk_anim.tres" }));
});

test("only Unity and Unreal have a node editor page", () => {
  assert.equal(graphPage("unity"), "#/unity");
  assert.equal(graphPage("unreal"), "#/unreal");
  assert.equal(graphPage("godot"), undefined);
});
