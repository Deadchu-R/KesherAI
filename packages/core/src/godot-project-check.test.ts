import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkGodotProject, describeGodotCheck, extResourcePaths, godotProjectCheckTools, projectPaths } from "./godot-project-check.js";

const PROJECT = `config_version=5\n\n[application]\n\nrun/main_scene="res://main.tscn"\n\n[autoload]\n\nGame="*res://scripts/game.gd"\nGone="res://scripts/gone.gd"\n\n[display]\n\nwindow/size/width=1080\n`;
const SCENE = `[gd_scene load_steps=3 format=3]\n\n[ext_resource type="Script" path="res://scripts/game.gd" id="1"]\n[ext_resource type="Texture2D" path="res://art/missing.png" id="2"]\n[ext_resource type="Texture2D" path="res://../outside.png" id="3"]\n\n[node name="Main" type="Node2D"]\n`;

test("paths are read from scenes and project.godot", () => {
  assert.deepEqual(extResourcePaths(SCENE), ["res://scripts/game.gd", "res://art/missing.png", "res://../outside.png"]);
  assert.deepEqual(projectPaths(PROJECT), ["res://main.tscn", "res://scripts/game.gd", "res://scripts/gone.gd"]);
});

test("a project check lists only the links that lead nowhere", async () => {
  const dir = await mkdtemp(join(tmpdir(), "godot-check-"));
  try {
    await mkdir(join(dir, "scripts"), { recursive: true });
    await mkdir(join(dir, ".godot"), { recursive: true });
    await writeFile(join(dir, "project.godot"), PROJECT);
    await writeFile(join(dir, "main.tscn"), SCENE);
    await writeFile(join(dir, "scripts", "game.gd"), "extends Node\n");
    await writeFile(join(dir, ".godot", "cache.tscn"), SCENE);
    const c = await checkGodotProject(dir);
    assert.equal(c.scanned, 1);
    assert.deepEqual(c.broken.map((b) => `${b.from} -> ${b.to}`).sort(), [
      "main.tscn -> res://../outside.png",
      "main.tscn -> res://art/missing.png",
      "project.godot -> res://scripts/gone.gd",
    ]);
    const tool = godotProjectCheckTools(() => undefined)[0]!;
    assert.match((await tool.run({ project: dir }, {} as never)).output, /3 broken link\(s\)[\s\S]*art\/missing\.png/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("the tool asks for a project and says when there is no project.godot", async () => {
  const tool = godotProjectCheckTools(() => undefined)[0]!;
  assert.match((await tool.run({}, {} as never)).output, /Give the project folder/);
  const dir = await mkdtemp(join(tmpdir(), "godot-check-"));
  try {
    assert.match((await tool.run({ project: dir }, {} as never)).output, /No project\.godot/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  assert.match(describeGodotCheck({ scanned: 2, skipped: 0, broken: [], truncated: false }), /No broken res:\/\/ links/);
});

test("a project.godot over the size cap is refused, not read", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-godot-big-"));
  try {
    await writeFile(join(dir, "project.godot"), Buffer.alloc(4 * 1024 * 1024 + 1, 0x20));
    await assert.rejects(checkGodotProject(dir), /too large/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
