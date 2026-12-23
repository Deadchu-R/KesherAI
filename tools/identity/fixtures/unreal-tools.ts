/** Golden fixtures of Unreal's source and level tools, for tests/games_unreal_tools.rs (K143): a fake bridge and a made-up project. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { newProjectFiles, unrealTools } from "../../../packages/core/src/unreal-tools.js";
import { actorLine, levelFromHeader, quatToRotator, unrealLevelTools } from "../../../packages/core/src/unreal-level-tools.js";
import { unrealNiagaraWriteTools } from "../../../packages/core/src/unreal-niagara-check.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
for (const engine of ["5.8", "5.4", "5.12", "6.0", ""]) {
  const out = newProjectFiles("AutoShooter", engine);
  const id = /ProjectID=(\w{32})/.exec(out["Config/DefaultGame.ini"]!)![1]!;
  cases.push({ fn: "new", engine, id, out: Object.entries(out) });
}
const quats = [[0, 0, 0, 1], [0, 0, 0.7071068, 0.7071068], [0, 0.7071068, 0, 0.7071068], [0, -0.7071068, 0, 0.7071068], [0.1, 0.2, 0.3, 0.9], [0.5, -0.5, 0.5, 0.5], [1, 0, 0, 0], []];
for (const q of quats) cases.push({ fn: "rotator", q, out: quatToRotator(q) });
const actors = [
  { id: "StaticMeshActor_0", name: "Floor", class: "StaticMeshActor", position: [0.04, -10.05, 100], rotation: [0.1, 0.2, 0.3, 0.9], scale: [1, 2.00051, 1], mesh: "/Engine/BasicShapes/Cube.Cube", slots: [{ component: "Mesh", materials: [{ slot: 0, material: "/Game/M.M" }, { slot: "Top", material: "" }] }] },
  { id: "Light", name: "Light", class: "PointLight", rotation: [0, 0, 0, 1], scale: [1, 1, 1], components: ["a", "b", "c", "d", "e", "f", "g", "h", "i"], parent: "Floor", folder: "Lights" },
];
for (const a of actors) cases.push({ fn: "actor", actor: a, out: actorLine(a as never) });
const header = {
  exports: [
    { className: "World", outer: 0, objectName: "Arena" },
    { className: "Level", outer: 1, objectName: "PersistentLevel" },
    { className: "StaticMeshActor", outer: 2, objectName: "StaticMeshActor_1" },
    { className: "StaticMeshComponent", outer: 3, objectName: "Mesh0" },
    { className: "WorldSettings", outer: 2, objectName: "WorldSettings" },
    { className: "PointLight", outer: 2, objectName: "PointLight_0" },
    { className: "DefaultPhysicsVolume", outer: 2, objectName: "d" },
  ],
  imports: [{ className: "Package", outer: 0, objectName: "/Game/Materials/M_B" }, { className: "Material", outer: -1, objectName: "M_B" }, { className: "MaterialInstanceConstant", outer: 0, objectName: "MI_A" }, { className: "Material", outer: -1, objectName: "M_B" }],
};
cases.push({ fn: "header", header, out: levelFromHeader(header as never) });

function project() {
  const dir = mkdtempSync(join(tmpdir(), "unreal-"));
  writeFileSync(join(dir, "Game.uproject"), '{"EngineAssociation":"5.8"}');
  mkdirSync(join(dir, "Source/Game"), { recursive: true });
  writeFileSync(join(dir, "Source/Game/Game.Build.cs"), 'PublicDependencyModuleNames.AddRange(new string[] { "Core" });');
  writeFileSync(join(dir, "Source/Game/a.txt"), "no");
  writeFileSync(join(dir, "Source/Big.h"), "x".repeat(9000));
  mkdirSync(join(dir, "Content/Maps/__ExternalX"), { recursive: true });
  writeFileSync(join(dir, "Content/Maps/Arena.umap"), "");
  writeFileSync(join(dir, "Content/Maps/__ExternalX/no.umap"), "");
  writeFileSync(join(dir, "Content/B.UMAP"), "");
  return dir;
}
const calls: Array<[string, Record<string, unknown>]> = [
  ["unreal_list_source", {}],
  ["unreal_read_source", { path: "Source/Big.h" }],
  ["unreal_read_source", { path: "Content/x.ini" }],
  ["unreal_read_source", { path: "../x" }],
  ["unreal_write_source", { path: "Source/Game/A.h", content: "UCLASS()\nclass A : public AActor {};\n" }],
  ["unreal_write_source", { path: "Source/Game/B.cpp", content: "int x;\n" }],
  ["unreal_write_source", { path: "Config/x.ini", content: "a=1" }],
  ["unreal_write_source", { path: "Source/x.txt", content: "a" }],
  ["unreal_list_source", {}],
];
for (const chosen of [true, false]) {
  const dir = project();
  const tools = unrealTools({ project: chosen ? dir : undefined }, join(dir, "logs"));
  for (const [tool, input] of chosen ? calls : calls.slice(0, 2)) {
    let said: string;
    try {
      said = (await tools.find((t) => t.spec.name === tool)!.run(input, {} as never)).output;
    } catch (e) {
      said = (e as Error).message;
    }
    cases.push({ fn: "source", chosen, tool, input, said });
  }
  rmSync(dir, { recursive: true, force: true });
}

const many = Array.from({ length: 90 }, (_, i) => ({ id: `A_${i}`, name: `A_${i}`, class: i % 2 ? "PointLight" : "StaticMeshActor" }));
async function level(tool: string, input: Record<string, unknown>, o: { connected?: boolean; available?: boolean; bridge?: boolean; chosen?: boolean; read?: unknown; knows?: string; phones?: unknown[]; card?: boolean } = {}) {
  const dir = project();
  const log: unknown[] = [];
  const read = o.read ?? { path: "/Game/Maps/Arena", actors };
  const bridge = {
    connected: !!o.connected,
    available: o.available !== false,
    standIn: async (cmd: string, arg?: string) => (log.push(["standIn", cmd, arg ?? null]), cmd === "levels" ? { levels: ["/Game/A", "/Game/B"] } : read),
    keptStandIn: async (cmd: string, arg: string) => (log.push(["kept", arg]), read),
    project: async () => (o.knows === undefined ? "C:/G/Game.uproject" : o.knows || undefined),
    request: async (cmd: string, payload: unknown) => (log.push(["request", cmd, payload]), { updated: 2 }),
    applyMaterial: async (lv: string, change: unknown) => (log.push(["apply", lv, change]), { actor: "Floor", component: "Mesh", slot: "0", from: "", to: "/Game/M" }),
    enqueue: async (edit: Record<string, unknown>) => (log.push(["enqueue", { ...edit, baseAt: "NOW" }]), edit),
    scheduleSync: () => undefined,
  };
  const deps = { ...(o.bridge === false ? {} : { bridge: bridge as never }), projectDir: () => (o.chosen === false ? undefined : dir), phones: () => (o.phones ?? []) as never };
  const tools = [...unrealLevelTools(deps), ...unrealNiagaraWriteTools(deps)];
  const found = tools.find((t) => t.spec.name === tool)!;
  const said = o.card ? await found.preview!(input, {} as never) : (await found.run(input, {} as never)).output;
  cases.push({ fn: "level", tool, input, setup: o, said, log });
  rmSync(dir, { recursive: true, force: true });
}
await level("unreal_inspect_level", {});
await level("unreal_inspect_level", {}, { connected: true });
await level("unreal_inspect_level", {}, { chosen: false });
await level("unreal_inspect_level", { level: "/Game/Maps/Arena.Arena" }, { connected: true });
await level("unreal_inspect_level", { level: "/Game/Maps/Arena", filter: "LIGHT", limit: 3 }, { connected: true, read: { path: "/Game/L", actors: many, partitioned: true, cached: true } });
await level("unreal_inspect_level", { level: "/Game/Maps/Arena", full: true }, { read: { path: "/Game/L", actors: many } });
await level("unreal_inspect_level", { level: "/Game/Maps/Arena" });
await level("unreal_inspect_level", { level: "/Game/Maps/../x" });
await level("unreal_inspect_level", { level: "/Game/Maps/Arena" }, { chosen: false, bridge: false });
await level("unreal_phone_budget", { level: "x" });
await level("unreal_phone_budget", { level: "/Game/Maps/Arena" });
const ask = { level: "/Game/Maps/Arena", actor: " Floor ", material: "/Game/Materials/M" };
for (const o of [{ connected: true }, {}, { bridge: false }, { available: false }, { knows: "" }]) await level("unreal_apply_material", ask, o);
for (const bad of [{ level: "Maps" }, { actor: "" }, { material: "/Other/M" }, { slot: "a/b" }, { component: "a:b" }]) await level("unreal_apply_material", { ...ask, ...bad });
const phones = [{ tier: "low", name: "p", android: 10, screen: { w: 1, h: 2, hz: 60 }, gpuFamily: "x" }];
const params = [{ name: "User.Rate", type: "float", value: 2.5 }, { name: "Tint", type: "color", value: [1, 0, 0, 1] }];
for (const o of [{ connected: true }, {}, { bridge: false }, { available: false }, { knows: "" }]) {
  await level("unreal_niagara_set_params", { system: " /Game/VFX/NS_Fire ", params }, o);
  await level("unreal_niagara_set_scalability", { system: "/Niagara/NS_Fire", scalability: { maxParticles: 5000, gpu: true } }, { ...o, phones });
}
await level("unreal_niagara_set_scalability", { system: "/Engine/NS", scalability: { maxParticles: 10 } }, { connected: true });
for (const system of ["/Game/../x", "/Other/x", "/Game/", "x", "/Game/a..b"]) await level("unreal_niagara_set_params", { system, params });
await level("unreal_niagara_set_params", { system: "/Game/NS", params: [] });
await level("unreal_niagara_set_scalability", { system: "/Game/NS", scalability: { cull: 1 } });
for (const o of [{ connected: true }, {}, { bridge: false }]) {
  for (const more of [{}, { slot: "1", component: "Mesh" }, { actor: "StaticMeshActor_0", slot: "0" }, { actor: "a>b", material: "/Engine/M" }, { component: "Other" }, { level: "x" }]) {
    await level("unreal_apply_material", { ...ask, ...more }, { ...o, card: true });
  }
}
// The approval cards' previews.
for (const chosen of [true, false]) {
  const dir = project();
  const tools = unrealTools({ project: chosen ? dir : undefined }, join(dir, "logs"));
  const asks: Array<[string, Record<string, unknown>]> = [
    ["unreal_create_project", { name: "Shooter" }],
    ["unreal_create_project", { name: "Shooter", folder: "D:/Games" }],
    ["unreal_write_source", { path: "Source/Game/Game.Build.cs", content: "PublicDependencyModuleNames.AddRange(new string[] { \"Engine\" });\n" }],
    ["unreal_write_source", { path: "Source/Game/New.h", content: "#pragma once\n" }],
    ["unreal_write_source", { path: "../x.h", content: "abc" }],
    ["unreal_compile", {}],
    ["unreal_python", { code: "print(1)" }],
    ["unreal_python", { code: "x = 1\n  from unreal import Actor\n" }],
    ["unreal_python", { code: "import unrealistic\n" + "y".repeat(2100) }],
    ["unreal_open_editor", {}],
    ["unreal_package", {}],
    ["unreal_package", { target: "android" }],
    ["unreal_port_plugin", { plugin: "Water", engine: "5.8" }],
    ["unreal_port_plugin", { plugin: "Water", engine: "5.8", install_to: "engine" }],
  ];
  for (const [tool, input] of asks) {
    const said = await tools.find((t) => t.spec.name === tool)!.preview!(input, {} as never);
    cases.push({ fn: "preview", chosen, tool, input, said: String(said).replaceAll(dir, "PROJECT").replaceAll(homedir(), "HOME") });
  }
  rmSync(dir, { recursive: true, force: true });
}
writeGolden("games-unreal-tools", cases);
console.log(cases.length);
