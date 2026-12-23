/** Golden fixtures of the Unreal install and plugin finding for tests/unreal_install.rs (K142): made-up trees. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { batchStateOf, enableBridgeInProject, enableUnrealMcp, keepEditorPluginsOutOfGame, launcherEngines, loggedEngines, manifestEngines } from "../../../packages/core/src/unreal-install.js";
import { majorMinor, splitPluginVersion, unrealSupport } from "../../../packages/core/src/engine-support.js";
import { compileErrors, describePlugins, listPlugins } from "../../../packages/core/src/unreal-plugins.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const launcher = JSON.stringify({ InstallationList: [{ AppName: "UE_5.4", InstallLocation: "C:\\E\\UE_5.4" }, { AppName: "UE_5.10", InstallLocation: "C:\\E\\UE_5.10" }, { AppName: "Fortnite", InstallLocation: "x" }, { AppName: "UE_4.27" }, { AppName: "UE_4.27", InstallLocation: "D:\\UE" }] });
for (const text of ["", "{}", launcher]) add("launcher", { text }, launcherEngines(text));
add("manifests", { texts: ['{"AppName":"UE_5.6","InstallLocation":"E:\\\\UE_5.6"}', "nope", '{"AppName":"UE_5.6x","InstallLocation":"a"}', "{}"] }, manifestEngines(['{"AppName":"UE_5.6","InstallLocation":"E:\\\\UE_5.6"}', "nope", '{"AppName":"UE_5.6x","InstallLocation":"a"}', "{}"]));
const log = "x DestinationPath='E:\\EpicGames\\UE_5.8'\r\nDestinationPath: C:\\Games\\UE_5.3\\sub  \nDestinationPath='e:\\epicgames\\ue_5.8' x\nDestinationPath=E:\\EPICGAMES\\UE_5.8\nDestinationPath='/x/UE_5.1'\nDestinationPath='F:\\no'";
add("logged", { log }, loggedEngines(log));
for (const version of ["", "5.4", "UE_4.27", "6000.2.0b6", "5.1", "5.8.2", "{GUID}", "v.1"]) add("support", { version }, [majorMinor(version) ?? null, unrealSupport(version)]);
for (const version of ["", "0.1.33", " v0.1.33-ue4.27", "1.2.x", "abc", "0.1-UE5.0.1"]) add("plugin", { version }, splitPluginVersion(version));
for (const [engine, plugin, latest] of [["5.4", "0.1.3", "0.1.3"], ["5.4", null, "0.1.3"], ["4.27", "0.1.3-ue4.27", "0.1.3"], ["4.27", "0.1.2-ue4.27", "0.1.3"], ["5.0", "0.1.1", "0.1.3"], ["", "0.1.9", "0.1.33"]] as const) add("batch", { engine, plugin, latest }, batchStateOf({ engine, plugin }, latest));
const build = "a\n C:\\x\\Source\\A.cpp(1): error C2065: y\r\nD:/p/Source/B.cpp:1: error: z\nerror C2065: y\nsomething: fatal error here\n C:\\x\\Source\\A.cpp(1): error C2065: y\nerrors: 0";
add("errors", { log: build, max: 12 }, compileErrors(build, 12));

const projects = [
  '{\n\t"EngineAssociation": "5.4"\n}',
  '\uFEFF{\r\n"EngineAssociation":"4.27","Plugins":[{"Name":"PythonScriptPlugin","Enabled":true},{"Name":"KesherAIBridge","Enabled":false}]}',
  '{"EngineAssociation":"5.8","Plugins":[{"Name":"ModelContextProtocol","Enabled":false},{"Name":"AllToolsets","Enabled":true,"TargetAllowList":["Editor"]}],"Modules":[]}',
  '{"EngineAssociation":"5.2","Plugins":[{"Name":"KesherAIBridge","Enabled":true}]}',
];
const inis = ["", "[/Script/ModelContextProtocolEngine.ModelContextProtocolSettings]\nbAutoStartServer = False\nPort=1\n", "[A]\nb=1\n\n", "bAutoStartServer=true"];
const platform = process.platform === "win32" ? "WindowsEditor" : process.platform === "darwin" ? "MacEditor" : "LinuxEditor";
for (const [i, project] of projects.entries()) {
  for (const fn of ["keep", "enable", "mcp"] as const) {
    const root = mkdtempSync(join(tmpdir(), "kesher-unreal-"));
    const ini = join(root, "Saved", "Config", platform, "EditorPerProjectUserSettings.ini");
    mkdirSync(dirname(ini), { recursive: true });
    writeFileSync(join(root, "P.uproject"), project);
    if (inis[i]) writeFileSync(ini, inis[i]!);
    const said = await (fn === "keep" ? keepEditorPluginsOutOfGame(root) : fn === "enable" ? enableBridgeInProject(root) : enableUnrealMcp(root));
    const read = (p: string) => { try { return readFileSync(p, "utf8"); } catch { return null; } };
    add(fn, { project, ini: inis[i] }, [said.replaceAll(root, "ROOT").replaceAll("\\", "/"), read(join(root, "P.uproject")), read(join(root, "P.uproject.kesher-backup")), fn === "mcp" ? read(ini) : null]);
    rmSync(root, { recursive: true, force: true });
  }
}

const tree: Record<string, string> = {
  "P/P.uproject": '{"Plugins":[{"Name":"Mine","Enabled":true},{"Name":"Paper2D"},{"Name":"Fab1","Enabled":false}]}',
  "P/Plugins/Mine/Mine.uplugin": '\uFEFF{"VersionName":"1.0","FriendlyName":"My plugin"}',
  "P/Plugins/Mine/Source/a.cpp": "", "P/Plugins/Mine/Sub/Inner.uplugin": "{}",
  "P/Plugins/Group/Other/Other.uplugin": '{"VersionName":2,"EngineVersion":"5.3.0"}', "P/Plugins/Group/Other/Binaries/Win64/x.dll": "",
  "P/Plugins/Bad/Bad.uplugin": "{", "P/Plugins/Source/Hidden/Hidden.uplugin": "{}",
  "E/Engine/Plugins/Fab/Fab1/Fab1.uplugin": '{"EngineVersion":"5.4.0","FriendlyName":""}',
};
const root = mkdtempSync(join(tmpdir(), "kesher-plugins-"));
for (const [path, text] of Object.entries(tree)) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
for (const includeEngine of [false, true]) {
  const found = await listPlugins({ projectDir: join(root, "P"), uproject: join(root, "P", "P.uproject"), enginePath: join(root, "E"), includeEngine });
  add("plugins", { files: tree, includeEngine }, describePlugins(found, "5.4").replaceAll(root, "ROOT").replaceAll("\\", "/"));
}
rmSync(root, { recursive: true, force: true });
writeGolden("unreal-install", cases);
