import { test } from "node:test";
import assert from "node:assert/strict";
import { nextWorkspaceTab, workspaceChatLine } from "./workspace-line.js";

test("the chat line names the engine, project, folder and pane, and strips brackets and line breaks", () => {
  assert.equal(workspaceChatLine("godot", "My [Game]\n", "D:/Games/My", "view"), "[Godot project: My Game — D:/Games/My; workspace pane: view] ");
});

test("tabs wrap around both ways", () => {
  assert.equal(nextWorkspaceTab("code", 1), "scene");
  assert.equal(nextWorkspaceTab("scene", -1), "code");
  assert.equal(nextWorkspaceTab("scene", 1), "view");
});
