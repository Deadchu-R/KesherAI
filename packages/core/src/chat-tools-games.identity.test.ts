/**
 * Identity cases for the Rust port of chat-tools-games.ts (apps/kesherd/crates/kesher-tools/src/chat_tools_games.rs):
 * `engineWrites` and `withCheckpoints`. `gameTools` is not ported yet. Paths are written with `/` (Node's join on
 * Windows writes `\`), made-up data only.
 */
import assert from "node:assert/strict";
import test from "node:test";
import type { AgentTool } from "@kesher/agent";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { engineWrites, withCheckpoints, type ProjectDirs } from "./chat-tools-games.js";

const slash = (v: unknown): unknown => JSON.parse(JSON.stringify(v ?? null).replace(/\\\\/g, "/"));

const full: ProjectDirs = { unity: "/p/Unity Game", unreal: "/p/Arena", godot: "/p/godot" };
const none: ProjectDirs = {};
const writes: Array<[string, Record<string, unknown>, ProjectDirs]> = [
  ["unity_write_script", { path: "Assets/Scripts/Hero.cs" }, full],
  ["unity_write_script", { path: "" }, full],
  ["unity_write_script", { path: 5 }, full],
  ["unity_write_script", { path: "Assets/a.cs" }, none],
  ["unity_write_script", { path: "Assets/../../x.cs" }, full],
  ["unity_scene", { action: "save", path: "Assets/Main.unity" }, full],
  ["unity_scene", { action: "load", path: "Assets/Main.unity" }, full],
  ["unity_scene", { action: "save" }, full],
  ["unity_change_graph", { path: "Assets/AI/Enemy.asset" }, full],
  ["unity_change_graph", { path: "Assets/Main.unity#Player/Body@0" }, full],
  ["unity_change_graph", { path: "Packages/x.asset" }, full],
  ["unity_change_graph", { path: "Assets/../x.asset" }, full],
  ["unreal_change_graph", { path: "/Game/Blueprints/BP_Hero.BP_Hero" }, full],
  ["unreal_change_graph", { path: "/Game/Blueprints//BP_Hero" }, full],
  ["unreal_change_graph", { path: "/Game/.hidden" }, full],
  ["unreal_change_graph", { path: "/Game/A/b.C/d" }, full],
  ["unreal_change_graph", { path: "/Game/שלום/דמות" }, full],
  ["unreal_change_graph", { path: "/Game/X" }, none],
  ["unreal_play_test", { action: "save", name: "My Test!" }, full],
  ["unreal_play_test", { save: true, plan: { name: "  שלום עולם  " } }, full],
  ["unreal_play_test", { save: true, plan: { name: 12 } }, full],
  ["unreal_play_test", { save: true, plan: [1] }, full],
  ["unreal_play_test", { save: true, name: "", plan: { name: "x" } }, full],
  ["unreal_play_test", { save: true, name: "!!!" }, full],
  ["unreal_play_test", { save: "true", name: "x" }, full],
  ["unreal_play_test", { name: "x" }, full],
  ["unreal_play_test", { save: true, name: "x".repeat(80) }, full],
  ["unreal_apply_material", { level: " /Game/Maps/Arena.Arena " }, full],
  ["unreal_apply_material", { level: 3 }, full],
  ["unreal_apply_material", { level: "Maps/Arena" }, full],
  ["unreal_blockout", { level: "/Game/Maps/Arena.Arena:PersistentLevel" }, full],
  ["unreal_blockout", {}, full],
  ["level_arrange", { scene: "Assets/Scenes/Main.unity" }, full],
  ["level_arrange", { scene: "Assets/../Main.unity" }, full],
  ["level_arrange", { scene: "Assets/Main.txt" }, full],
  ["level_arrange", { scene: "ASSETS/Main.UNITY" }, full],
  ["level_arrange", {}, { unity: "/p/u" }],
  ["level_move", { level: "/Game/Maps/Arena.Arena" }, full],
  ["level_move", { level: "/Game/Maps/Arena", engine: "unity" }, full],
  ["level_move", { level: "/Game/Maps/Arena", engine: "unreal" }, { unreal: "/p/Arena" }],
  ["level_move", { level: "Maps/Arena" }, { unreal: "/p/Arena" }],
  ["level_move", { scene: null, level: "/Game/L" }, full],
  ["level_move", { scene: 7 }, { unity: "/p/u" }],
  ["level_move", {}, full],
  ["unreal_write_source", { path: "Source/Arena/Hero.cpp" }, full],
  ["unreal_write_source", { path: "Source/Arena/Hero.cpp" }, { unity: "/p/u" }],
  ["godot_file", { action: "write", file: "res://scripts/hero.gd" }, full],
  ["godot_file", { action: "write", file: "  scripts/שלום.gd " }, full],
  ["godot_file", { action: "write", file: "   " }, full],
  ["godot_file", { action: "write", file: 4 }, full],
  ["godot_file", { action: "read", file: "res://a.gd" }, full],
  ["godot_scene", { action: "new", scene: "res://Main.tscn" }, full],
  ["godot_scene", { action: "save", scene: "Main.tscn" }, full],
  ["godot_scene", { action: "open", scene: "Main.tscn" }, full],
  ["godot_edit", { path: "x" }, full],
  ["unknown_tool", {}, full],
];

const writeInputs: Array<[string, string, string, Record<string, unknown>]> = [
  ["unity_write_script", "path", "Assets/דמות.cs", {}],
  ["unity_scene", "path", "Assets/שלב.unity", { action: "save" }],
  ["unity_change_graph", "path", "Assets/אויב.asset", {}],
  ["unreal_change_graph", "path", "/Game/שלום/דמות", {}],
  ["unreal_play_test", "name", "שלום עולם", { save: true }],
  ["unreal_apply_material", "level", "/Game/Maps/שלב.שלב", {}],
  ["unreal_blockout", "level", "/Game/Maps/שלב.שלב", {}],
  ["level_arrange", "scene", "Assets/שלב.unity", {}],
  ["level_move", "level", "/Game/Maps/שלב.שלב", { engine: "unreal" }],
  ["unreal_write_source", "path", "Source/דמות.cpp", {}],
  ["godot_file", "file", "res://scripts/דמות.gd", { action: "write" }],
  ["godot_scene", "scene", "res://שלב.tscn", { action: "save" }],
];
for (const [name, field, hebrew, input] of writeInputs) {
  for (const value of ["", 42, hebrew]) {
    writes.push([name, { ...input, [field]: value }, full]);
  }
}

type Run = { name: string; input: Record<string, unknown> };
type CheckpointCase = { tools: Array<{ name: string; risk: string }>; run: Run; turn: { id: string; label: string } | null; store: string; dirs: ProjectDirs; chat: string };
const script = (risk: string): CheckpointCase["tools"] => [{ name: "unity_write_script", risk }];
const asset: Run = { name: "unity_write_script", input: { path: "Assets/A.cs" } };
const turn = { id: "t1", label: "x" };
const godotWrite: Run = { name: "godot_file", input: { action: "write", file: "a.gd" } };
const checkpointCases: CheckpointCase[] = [
  { tools: script("write"), run: asset, turn: { id: "t1", label: "Add hero" }, store: "created", dirs: full, chat: "c1" },
  { tools: script("write"), run: asset, turn: null, store: "created", dirs: full, chat: "שיחה" },
  { tools: script("write"), run: { name: asset.name, input: { path: "Assets/דמות.cs" } }, turn: { id: "t2", label: "הוסף דמות" }, store: "created", dirs: { unity: "/p/משחק" }, chat: "שיחה" },
  { tools: script("write"), run: { name: asset.name, input: { path: "" } }, turn, store: "created", dirs: full, chat: "c1" },
  { tools: script("write"), run: { name: asset.name, input: { path: 42 } }, turn, store: "created", dirs: full, chat: "c1" },
  { tools: script("write"), run: asset, turn, store: "existing", dirs: full, chat: "c1" },
  { tools: script("write"), run: asset, turn, store: "none", dirs: full, chat: "c1" },
  { tools: script("write"), run: asset, turn, store: "throws", dirs: full, chat: "c1" },
  { tools: script("read"), run: asset, turn, store: "created", dirs: full, chat: "c1" },
  { tools: [{ name: "godot_file", risk: "write" }], run: { name: "godot_file", input: { action: "read" } }, turn: null, store: "created", dirs: full, chat: "c1" },
  { tools: [{ name: "godot_file", risk: "write" }], run: godotWrite, turn: null, store: "created", dirs: { godot: "/p/godot/" }, chat: "c1" },
  { tools: [{ name: "godot_file", risk: "write" }], run: godotWrite, turn: null, store: "created", dirs: none, chat: "c1" },
];

/** Runs `withCheckpoints` over a fake store and a fake tool. */
async function checkpointed(c: CheckpointCase): Promise<unknown> {
  const captures: unknown[] = [];
  const created: string[] = [];
  const ran: string[] = [];
  const store = {
    async capture(meta: unknown, files: string[]) {
      captures.push({ meta, files });
      if (c.store === "throws") throw new Error("disk");
      if (c.store === "none") return undefined;
      return { checkpoint: { id: "cp1" }, created: c.store === "created" };
    },
  };
  const tools = c.tools.map((t) => ({ risk: t.risk, spec: { name: t.name, description: "", inputSchema: {} }, async run() { ran.push(t.name); return { output: "ok" }; } }) as unknown as AgentTool);
  const wrapped = withCheckpoints(tools, { store: store as never, chatId: c.chat, dirs: () => c.dirs, turn: () => c.turn ?? undefined, onCreated: (id) => created.push(id) });
  const real = Date.now;
  Date.now = () => 1700000000000;
  try {
    await wrapped.find((t) => t.spec.name === c.run.name)!.run(c.run.input, {} as never);
  } finally {
    Date.now = real;
  }
  return slash({ captures, created, ran });
}

async function build(): Promise<unknown[]> {
  const cases: unknown[] = [];
  for (const [name, input, dirs] of writes) cases.push({ fn: "engineWrites", in: { name, input, dirs }, out: slash(engineWrites(name, input, dirs) ?? null) });
  for (const c of checkpointCases) cases.push({ fn: "withCheckpoints", in: c, out: await checkpointed(c) });
  return cases;
}

test("chat-tools-games identity fixture", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_tools_games", cases);
  assert.deepEqual(readGolden("chat_tools_games").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
