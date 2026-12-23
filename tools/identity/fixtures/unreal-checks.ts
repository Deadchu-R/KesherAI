/** Golden fixtures of the Unreal checks for tests/unreal_checks.rs (K144): made-up projects and logs. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { checkNiagaraParams, checkNiagaraScalability } from "../../../packages/shared/src/niagara-params.js";
import { checkUe4Preflight, checkUnrealProject, describeUe4Preflight, describeUnrealCheck, iniMapPaths, patchUe4Preflight, uprojectModules } from "../../../packages/core/src/unreal-project-check.js";
import { formatUbtDiagnostics, parseUbtDiagnostics } from "../../../packages/core/src/unreal-build-errors.js";
import { lintUnrealSource, shortErrors } from "../../../packages/core/src/unreal-lint.js";
import { niagaraAdvice, unrealNiagaraCheckTools } from "../../../packages/core/src/unreal-niagara-check.js";
import { profileLevel, profileText } from "../../../packages/core/src/unreal-profile.js";
import { packageNameOf } from "../../../packages/core/src/uasset.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const text of ["", "\uFEFF{}", '{"Modules":[{"Name":"Game"},{"Name":"bad name"},{"Name":3},null]}', "{"]) add("modules", { text }, uprojectModules(text));
for (const text of [
  "[S]\nEditorStartupMap=/Game/Maps/A.A\r\n +GameDefaultMap = /Game/B?x (y)\nServerDefaultMap=/Other/C\nTransitionMap=\n/Game/Next\n",
  '+MapsToCook=(FilePath="/Game/M/One")\n+MapsToCook=(FilePath="/Game/M/Two"),(FilePath="/Game/")\nLocalMapOptions=/Game/M/One\nNope=/Game/Z',
]) add("maps", { text }, iniMapPaths(text));

const projects: Array<Record<string, string>> = [
  {},
  { "P.uproject": '{"Modules":[{"Name":"Game"},{"Name":"Gone"}]}', "Source/Game/Game.Build.cs": "", "Config/DefaultEngine.ini": "GameDefaultMap=/Game/Maps/A.A\nEditorStartupMap=/Game/../x\n", "Config/DefaultGame.ini": '+MapsToCook=(FilePath="/Game/Maps/A.A")\n+MapsToCook=(FilePath="/Game/Maps/B")\n', "Content/Maps/A.umap": "" },
  { "P.uproject": '\uFEFF{\r\n\t"FileVersion": 3.0,\r\n\t"Plugins": [{"Name":"PythonScriptPlugin","Enabled":false}]\r\n}', "Config/DefaultEngine.ini": "[/Script/PythonScript.PythonScriptPluginSettings]\r\nbEnableRemoteExecution=False\r\n[Other]\r\na=1\r\n" },
  { "P.uproject": '{"Plugins":[{"Name":"PythonScriptPlugin","Enabled":true},{"Name":"EditorScriptingUtilities","Enabled":true}],"Modules":[]}', "Config/DefaultEngine.ini": "[x]\n\n" },
];
for (const files of projects) {
  const root = mkdtempSync(join(tmpdir(), "kesher-unreal-"));
  mkdirSync(join(root, "Config"), { recursive: true });
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  const check = await checkUnrealProject(root);
  const before = await checkUe4Preflight(root);
  const said = await patchUe4Preflight(root);
  const read = (p: string) => { try { return readFileSync(join(root, p), "utf8"); } catch { return null; } };
  add("project", { files }, [check, describeUnrealCheck(check), before, describeUe4Preflight(before), said, read("P.uproject"), read("Config/DefaultEngine.ini")]);
  rmSync(root, { recursive: true, force: true });
}

const log = [
  "C:\\p\\Source\\A.cpp(12,5): error C2065: 'x': undeclared identifier", "  3>D:\\p\\Source\\A.h(7) : warning C4996: old", "Source/B.cpp:10:2: error: expected ';' [-Wfoo-bar]", "D:/x/Plugins/P/C.cpp:4: fatal error: 'no.h' file not found",
  "LINK : fatal error LNK1181: cannot open input file", "Foo.cpp.obj : error LNK2019: unresolved external symbol", "error LNK1120: 1 unresolved externals", "X.h(3): Error: Unrecognized type", "C:\\p\\Source\\A.cpp(12,5): error C2065: 'x': undeclared identifier",
  "Result: Failed (error)", "Total execution time: 3 s error", "random text: nothing", "f(1): error : y", "f(1) error C1: y", "UnrealHeaderTool failed with fatal things (2,3)", "a(b)(9): warning: z",
].join("\r\n");
for (const max of [50, 3]) add("ubt", { log, max }, [parseUbtDiagnostics(log, max), formatUbtDiagnostics(parseUbtDiagnostics(log, max))]);
for (const max of [30, 2]) add("short", { log, max }, shortErrors(log, max));

const header = `#include "CoreMinimal.h"\n#include "Components/Button.h"\n\n#include "Wrong.generated.h"\n#include "Slate.h"\n\n  UCLASS(Blueprintable)\nclass GAME_API Enemy : public ACharacter\n{\n};\nUSTRUCT()\nstruct GAME_API Data { GENERATED_BODY() };\n  UCLASS()\n  class UThing : public UObject {};\nUCLASS() class Comp : public UActorComponent {};\n`;
for (const [rel, content, buildCs] of [
  ["Source\\G\\Enemy.h", header, '"UMG"'], ["Enemy.h", "UENUM()\nenum class E {};", null], ["Enemy.generated.h", "#include <a.h>", null],
  ["A.cpp", "static FString Error(int a)\n{\n}\nvoid\nSwap(int& a, int& b) {\n}\nvoid Lex(int);\n#include \"AIController.h\"\nX::Align();\nvoid Align() {}", ""], ["B.h", "USTRUCT()\nstruct FOk { GENERATED_USTRUCT_BODY() };\n#include \"B.generated.h\"", null],
] as const) add("lint", { rel, content, buildCs }, lintUnrealSource(rel, content, buildCs ?? undefined));

for (const params of [
  null, [], [1], [{ name: "User.Rate", type: "float", value: 1.5 }, { name: "N", type: "int", value: 2 }], [{ name: "a", type: "float", value: "1" }], [{ name: "a", type: "int", value: 1.5 }], [{ name: "1a", type: "int", value: 1 }], [{ name: 5, type: "int", value: 1 }], [{ name: "a", type: "x" }],
  [{ name: "b", type: "bool", value: 1 }], [{ name: "v", type: "vector", value: [1, 2] }], [{ name: "c", type: "color", value: [0, 0, 0, 0] }], [{ name: "c", type: "color", value: [-1, 0, 0, 0] }], [{ name: "c", type: "color", value: [1, 0.5, 0, 1] }],
  [{ name: "m", type: "static_mesh", value: " /Game/A/B " }], [{ name: "m", type: "texture", value: "/Game/a/../b" }], [{ name: "A", type: "bool", value: true }, { name: "a", type: "bool", value: true }],
]) add("params", { params }, checkNiagaraParams(params));
const settings = [null, {}, { cullDistance: 5000, maxParticles: 100000, significance: "high", gpu: true }, { maxParticles: 1.5 }, { cullDistance: 0 }, { significance: "no" }, { gpu: 1 }, { typo: 1 }, { maxParticles: 100 }];
for (const s of settings) add("scalability", { settings: s }, checkNiagaraScalability(s));
const phone = (name: string, tier: "low" | "mid" | "high", hz: number) => ({ name, tier, screen: { w: 1, h: 2, hz }, android: 14 });
const phoneSets = [[], [phone("A", "high", 120), phone("B", "low", 90)], [phone("C", "high", 144)], [phone("D", "mid", 48)]];
for (const phones of phoneSets) {
  for (const input of [{}, { params: [{ name: "a", type: "float", value: 1 }], scalability: settings[2] }, { params: [], scalability: {} }, { scalability: { typo: 1 } }, { scalability: { maxParticles: 100, cullDistance: 100 } }]) {
    const tool = unrealNiagaraCheckTools(() => phones as never)[0]!;
    add("niagara", { input, phones }, (await tool.run(input, {} as never)).output);
  }
}
void niagaraAdvice;

const slot = (...materials: (string | null)[]) => [{ materials: materials.map((material) => ({ material })) }];
const actors = [
  { class: "PointLight" }, { class: "SpotLightActor" }, { class: "DirectionalLight" }, { class: "NiagaraActor" }, { class: "PostProcessVolume" }, { class: "Character" }, { class: "MyPawn" }, { class: "SkeletalMeshActor" },
  { class: "StaticMeshActor", slots: slot("/Game/M1", "/Game/M2", null) }, { class: "Thing", mesh: "/Game/SM" }, { class: "LandscapeProxy" },
];
for (const [list, phones, materials] of [[actors, phoneSets[1]!, ["/Game/M1", "/Game/M3"]], [[{ class: "StaticMeshActor" }], phoneSets[2]!, []]] as const) {
  const p = profileLevel(list as never, phones as never, [...materials]);
  add("profile", { actors: list, phones, materials }, [p, profileText("/Game/L", p)]);
}
for (const rel of ["Content/A/B.uasset", "content\\M.UMAP", "Content/.uasset", "Config/a.uasset", "Content/a.png"]) add("package", { rel }, packageNameOf(rel));
writeGolden("unreal-checks", cases);
