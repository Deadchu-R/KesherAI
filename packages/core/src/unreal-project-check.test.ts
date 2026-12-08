import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkUnrealProject, describeUnrealCheck, iniMapPaths, mapFile, unrealProjectCheckTools, uprojectModules } from "./unreal-project-check.js";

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
