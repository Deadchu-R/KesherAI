import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkBuildScenes, describeBuildScenes, parseBuildScenes, unityBuildScenesCheckTools } from "./unity-build-scenes-check.js";

const SETTINGS = `%YAML 1.1
%TAG !u! tag:unity3d.com,2011:
--- !u!1045 &1
EditorBuildSettings:
  m_ObjectHideFlags: 0
  serializedVersion: 2
  m_Scenes:
  - enabled: 1
    path: Assets/Scenes/Main.unity
    guid: 11111111111111111111111111111111
  - enabled: 0
    path: Assets/Scenes/Debug.unity
    guid: 22222222222222222222222222222222
  - enabled: 1
    path: Assets/Scenes/Gone.unity
    guid: 33333333333333333333333333333333
  - enabled: 1
    path: Assets/Scenes/Main.unity
    guid: 11111111111111111111111111111111
  - enabled: 1
    path: ../outside.unity
    guid: 44444444444444444444444444444444
  m_configObjects: {}
`;

test("the scene list is read from the settings text", () => {
  const l = parseBuildScenes(SETTINGS);
  assert.deepEqual(l.map((s) => `${s.enabled ? "on" : "off"} ${s.path}`), ["on Assets/Scenes/Main.unity", "off Assets/Scenes/Debug.unity", "on Assets/Scenes/Gone.unity", "on Assets/Scenes/Main.unity", "on ../outside.unity"]);
  assert.deepEqual(parseBuildScenes("EditorBuildSettings:\n  m_Scenes: []\n"), []);
});

test("a check reports missing, duplicate, switched-off and unlisted scenes, and never opens a path outside the project", async () => {
  const dir = await mkdtemp(join(tmpdir(), "build-scenes-"));
  try {
    await mkdir(join(dir, "ProjectSettings"), { recursive: true });
    await mkdir(join(dir, "Assets", "Scenes"), { recursive: true });
    await writeFile(join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.1f1\n");
    await writeFile(join(dir, "ProjectSettings", "EditorBuildSettings.asset"), SETTINGS);
    await writeFile(join(dir, "Assets", "Scenes", "Main.unity"), "%YAML 1.1\n");
    await writeFile(join(dir, "Assets", "Scenes", "Debug.unity"), "%YAML 1.1\n");
    await writeFile(join(dir, "Assets", "Scenes", "Level2.unity"), "%YAML 1.1\n");
    const c = await checkBuildScenes(dir);
    assert.deepEqual(c.missing, ["Assets/Scenes/Gone.unity", "../outside.unity"]);
    assert.deepEqual(c.duplicates, ["Assets/Scenes/Main.unity"]);
    assert.deepEqual(c.unlisted, ["Assets/Scenes/Level2.unity"]);
    const text = describeBuildScenes(c);
    assert.match(text, /lists 5 scene\(s\), 4 enabled/);
    assert.match(text, /file is missing[^\n]*\(2\)/);
    assert.match(text, /switched off[^\n]*\n- Assets\/Scenes\/Debug\.unity/);
    assert.match(text, /Level2\.unity/);
    assert.match((await unityBuildScenesCheckTools(() => dir, () => undefined)[0]!.run({}, {} as never)).output, /Listed more than once/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("no settings file, no enabled scene, a clean list, and a folder that is not a project", async () => {
  const dir = await mkdtemp(join(tmpdir(), "build-scenes-"));
  try {
    const tool = unityBuildScenesCheckTools(() => dir, () => undefined)[0]!;
    const bad = await tool.run({}, {} as never);
    assert.equal(bad.isError, true);
    await mkdir(join(dir, "ProjectSettings"), { recursive: true });
    await mkdir(join(dir, "Assets"), { recursive: true });
    await writeFile(join(dir, "ProjectSettings", "ProjectVersion.txt"), "m_EditorVersion: 6000.0.1f1\n");
    const none = describeBuildScenes(await checkBuildScenes(dir));
    assert.match(none, /no EditorBuildSettings\.asset/);
    assert.match(none, /no scene is enabled/);
    await writeFile(join(dir, "Assets", "A.unity"), "x");
    await writeFile(join(dir, "ProjectSettings", "EditorBuildSettings.asset"), "EditorBuildSettings:\n  m_Scenes:\n  - enabled: 1\n    path: Assets/A.unity\n    guid: 1\n");
    assert.match(describeBuildScenes(await checkBuildScenes(dir)), /No problems found/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
