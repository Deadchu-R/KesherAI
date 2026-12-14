import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkUnrealProject, describeUnrealCheck, iniMapPaths, mapFile, unrealProjectCheckTools, uprojectModules, checkUe4Preflight, patchUe4Preflight, describeUe4Preflight } from "./unreal-project-check.js";

const UPROJECT = JSON.stringify({ Modules: [{ Name: "Game", Type: "Runtime" }, { Name: "Gone" }, { Name: "../bad" }] });
const ENGINE = `[/Script/EngineSettings.GameMapsSettings]\nEditorStartupMap=/Game/Maps/Main.Main\nGameDefaultMap=/Game/Maps/Lost.Lost\nGlobalDefaultGameMode=/Script/Game.GameMode\nTransitionMap=/Game/../../evil\n`;
const GAME = `[/Script/UnrealEd.ProjectPackagingSettings]\n+MapsToCook=(FilePath="/Game/Maps/Extra")\n`;

test("modules and maps are read from the text files", () => {
  assert.deepEqual(uprojectModules(UPROJECT), ["Game", "Gone"]);
  assert.deepEqual(uprojectModules("not json"), []);
  assert.deepEqual(iniMapPaths(ENGINE), ["/Game/Maps/Main.Main", "/Game/Maps/Lost.Lost", "/Game/../../evil"]);
  assert.deepEqual(iniMapPaths(GAME), ["/Game/Maps/Extra"]);
  assert.equal(mapFile("/p/Content", "/Game/../../evil"), undefined);
  assert.ok(mapFile("/p/Content", "/Game/Maps/Main.Main")?.endsWith("Main.umap"));
});

test("a check lists only what is missing, and a path cannot leave Content", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ue-check-"));
  try {
    await mkdir(join(dir, "Source", "Game"), { recursive: true });
    await mkdir(join(dir, "Config"), { recursive: true });
    await mkdir(join(dir, "Content", "Maps"), { recursive: true });
    await writeFile(join(dir, "My.uproject"), UPROJECT);
    await writeFile(join(dir, "Source", "Game", "Game.Build.cs"), "");
    await writeFile(join(dir, "Config", "DefaultEngine.ini"), ENGINE);
    await writeFile(join(dir, "Config", "DefaultGame.ini"), GAME);
    await writeFile(join(dir, "Content", "Maps", "Main.umap"), "");
    const c = await checkUnrealProject(dir);
    assert.deepEqual(c.faults.map((f) => `${f.kind}:${f.what}`).sort(), ["map:/Game/../../evil", "map:/Game/Maps/Extra", "map:/Game/Maps/Lost.Lost", "module:Gone"]);
    assert.match(describeUnrealCheck(c), /4 fault\(s\)/);
    const tool = unrealProjectCheckTools(() => join(dir, "My.uproject"))[0]!;
    assert.match((await tool.run({}, {} as never)).output, /Gone/);
    assert.equal((await tool.run({ project: join(dir, "Nope") }, {} as never)).isError, true);
  } finally { await rm(dir, { recursive: true, force: true }); }
    });

  test("UE4.27 preflight detects missing plugins and remote execution", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ue4-pre-"));
    try {
      await mkdir(join(dir, "Config"), { recursive: true });
      await writeFile(join(dir, "Game.uproject"), JSON.stringify({ Plugins: [] }));
      await writeFile(join(dir, "Config", "DefaultEngine.ini"), "[/Script/Engine.RendererSettings]\nr.MobileHDR=False\n");
      const bad = await checkUe4Preflight(dir);
      assert.equal(bad.ok, false);
      assert.equal(bad.pythonPlugin, false);
      assert.equal(bad.editorUtils, false);
      assert.equal(bad.remoteExec, false);
      assert.match(describeUe4Preflight(bad), /preflight failed/);

      const fullIni = `[/Script/Engine.RendererSettings]\nr.MobileHDR=False\n\n[/Script/PythonScript.PythonScriptPluginSettings]\nbEnableRemoteExecution=True\n`;
      const fullUp = JSON.stringify({ Plugins: [{ Name: "PythonScriptPlugin", Enabled: true }, { Name: "EditorScriptingUtilities", Enabled: true }] });
      await writeFile(join(dir, "Game.uproject"), fullUp);
      await writeFile(join(dir, "Config", "DefaultEngine.ini"), fullIni);
      const good = await checkUe4Preflight(dir);
      assert.equal(good.ok, true);
      assert.equal(good.pythonPlugin, true);
      assert.equal(good.editorUtils, true);
      assert.equal(good.remoteExec, true);
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  test("UE4.27 patcher adds missing pieces and keeps backups without corrupting other sections", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ue4-patch-"));
    try {
      await mkdir(join(dir, "Config"), { recursive: true });
      const iniBefore = "[/Script/Engine.RendererSettings]\r\nr.MobileHDR=False\r\n\r\n[/Script/Engine.PhysicsSettings]\r\nbEnablePhysics=True\r\n";
      await writeFile(join(dir, "Game.uproject"), JSON.stringify({ Plugins: [{ Name: "Other", Enabled: true }] }));
      await writeFile(join(dir, "Config", "DefaultEngine.ini"), iniBefore);

      const msg = await patchUe4Preflight(dir);
      assert.match(msg, /patched/);

      const upAfter = JSON.parse(await readFile(join(dir, "Game.uproject"), "utf8")) as { Plugins: Array<{ Name: string; Enabled: boolean }> };
       assert.ok(upAfter.Plugins.some((p) => p.Name === "PythonScriptPlugin" && p.Enabled));
       assert.ok(upAfter.Plugins.some((p) => p.Name === "EditorScriptingUtilities" && p.Enabled));
       assert.ok(upAfter.Plugins.some((p) => p.Name === "Other" && p.Enabled));

       const iniAfter = await readFile(join(dir, "Config", "DefaultEngine.ini"), "utf8");
       assert.match(iniAfter, /\[\/Script\/PythonScript\.PythonScriptPluginSettings\]/);
       assert.match(iniAfter, /bEnableRemoteExecution=True/);
       assert.match(iniAfter, /r\.MobileHDR=False/);
       assert.match(iniAfter, /bEnablePhysics=True/);

       const ok = await checkUe4Preflight(dir);
       assert.equal(ok.ok, true);

       assert.ok(existsSync(join(dir, "Game.uproject.kesher-backup")));
       assert.ok(existsSync(join(dir, "Config", "DefaultEngine.ini.kesher-backup")));
    } finally { await rm(dir, { recursive: true, force: true }); }
  });
