/** Which tools and notes `gameTools` gives a chat, recorded for the Rust port (made-up projects only). */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { androidPhoneTools } from "./android-phone.js";
import { gameTools } from "./chat-tools-games.js";
import { collabPacketTools } from "./collab-packet.js";
import { unrealBuildTools } from "./engine-build-tools.js";
import { gameFindTool } from "./game-index.js";
import { MOD_NOTE, modTools } from "./game-mods.js";
import { gameTextureAuditTool } from "./game-texture-audit.js";
import { gameWorkspaceTool, WORKSPACE_NOTE } from "./game-workspace-tool.js";
import { godotProjectCheckTools } from "./godot-project-check.js";
import { GODOT_IDLE_NOTE, GODOT_NOTE, godotTools } from "./godot-tools.js";
import { graphTools } from "./graph-edit.js";
import { BUILD_RESEARCH_NOTE } from "./known-issues.js";
import { LEVEL_NOTE, levelDesignTools } from "./level-design-tools.js";
import { MATERIAL_GRAPH_NOTE, materialGraphTool } from "./material-graph-tool.js";
import { MODEL_BONES_NOTE, modelBonesTool } from "./model-bones-tool.js";
import { MODEL_CLEAN_NOTE, modelCleanTool } from "./model-clean-tool.js";
import { MODEL_COLLISION_NOTE, modelCollisionTool } from "./model-collision-tool.js";
import { MODEL_LOD_NOTE, modelLodTool } from "./model-lod-tool.js";
import { MODEL_ORIGIN_NOTE, modelOriginTool } from "./model-origin-tool.js";
import { MODEL_SOLIDIFY_NOTE, modelSolidifyTool } from "./model-solidify-tool.js";
import { MODEL_SUBDIVIDE_NOTE, modelSubdivideTool } from "./model-subdivide-tool.js";
import { MODEL_UNWRAP_NOTE, modelUnwrapTool } from "./model-unwrap-tool.js";
import { MODEL_UV_NOTE, modelUvTool } from "./model-uv-tool.js";
import { chosenPhones, phoneNote } from "./phones.js";
import { playTestTool } from "./play-test.js";
import { UNITY_NOTE, unityTools } from "./unity-tools.js";
import { VERSE_NOTE, uefnTools } from "./uefn-tools.js";
import { unrealLevelTools } from "./unreal-level-tools.js";
import { unrealProjectCheckTools } from "./unreal-project-check.js";
import { UNREAL_NOTE, unrealTools } from "./unreal-tools.js";

/** The facts `gameTools` looks at; every field absent means "no". */
interface Facts {
  unity?: { cliKnown?: boolean; project?: string };
  unityInChat?: boolean;
  unreal?: { available?: boolean; connected?: boolean };
  unrealInUse?: string;
  unrealEngines?: boolean;
  godot?: { connected?: boolean; installed?: boolean };
  mcp?: string[];
  fortnite?: boolean;
  plugins?: string[];
  phones?: string[];
}

const PLUGINS = ["material-doc", "skin", "subdivide", "origin", "uv-project", "uv-unwrap", "mesh-clean", "lod", "solidify", "collision"];
const names = (tools: Array<{ spec: { name: string } }>): string[] => tools.map((t) => t.spec.name);
const any = {} as never;

function run(f: Facts) {
  const deps = {
    config: { unity: { projects: [] }, phones: { targets: f.phones ?? [], custom: [] } },
    outputsDir: join(tmpdir(), "made-up-outputs"),
    registry: any,
    assets: any,
    plugins: { fileOf: (_: string, file: string) => (f.plugins?.includes(file.slice(3, -3)) ? file : undefined) },
    ...(f.unity ? { unity: { cliKnown: () => !!f.unity?.cliKnown, activeProject: f.unity.project, hasProject: () => false } } : {}),
    ...(f.unreal ? { unreal: { available: !!f.unreal.available, connected: !!f.unreal.connected } } : {}),
    ...(f.godot ? { godot: { installed: !!f.godot.installed, status: () => ({ connected: !!f.godot?.connected }) } } : {}),
    mcpTools: () => (f.mcp ?? []).map((name) => ({ spec: { name } })),
  };
  const got = gameTools({ deps: deps as never, unityInChat: !!f.unityInChat, unreal: f.unrealInUse === undefined ? {} : { project: f.unrealInUse }, unrealEngines: !!f.unrealEngines, jobs: () => any, refresh: () => {}, chatModel: () => undefined });
  return { tools: names(got.tools), notes: got.notes };
}

test("R45 gameTools identity", () => {
  const home = mkdtempSync(join(tmpdir(), "kesher-games-"));
  const before = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE };
  process.env.HOME = process.env.USERPROFILE = home;
  try {
    const unity = { cliKnown: true };
    const open = { cliKnown: true, project: "/made-up/יוניטי" };
    const all: Facts[] = [
      {},
      { unity, unityInChat: true },
      { unity },
      { unity: open },
      { unity: { project: "/made-up/Game" }, unityInChat: true },
      { unity: { cliKnown: true, project: "" } },
      { unreal: {} },
      { unreal: { available: true } },
      { unreal: { available: true, connected: true } },
      { unreal: { connected: true } },
      { unrealEngines: true },
      { unrealInUse: "/made-up/A.uproject", unrealEngines: true },
      { unrealInUse: "" },
      { mcp: ["ue_list_toolsets"] },
      { mcp: ["describe_toolset"] },
      { mcp: ["xlist_toolsets", "list_toolsets_x"] },
      { godot: {} },
      { godot: { installed: true } },
      { godot: { connected: true } },
      { plugins: PLUGINS },
      { plugins: ["material-doc"] },
      { plugins: PLUGINS.slice(1) },
      { plugins: ["skin", "lod"] },
      { plugins: ["subdivide"] },
      { phones: ["oneplus-13"] },
      { unity: open, phones: ["nope"] },
      { unity: open, unreal: { available: true, connected: true }, unrealInUse: "/made-up/A", godot: { connected: true }, mcp: ["list_toolsets"], plugins: PLUGINS },
    ];
    const first = chosenPhones([], []);
    assert.equal(first.length, 0);
    const phone = "oneplus-13";
    const cases: unknown[] = all.map((f) => ({ fn: "gameTools", in: f, out: run(f) }));
    mkdirSync(join(home, "Documents", "Fortnite Projects"), { recursive: true });
    cases.push({ fn: "gameTools", in: { fortnite: true }, out: run({ fortnite: true }) });
    const factory = (load: () => Promise<never>) => ({ load });
    cases.push({
      fn: "groups",
      in: null,
      out: {
        unity_graphs: names(graphTools("unity", any, any, () => undefined)),
        unreal_graphs: names(graphTools("unreal", any, any, () => undefined, async () => "")),
        play_test: names([playTestTool(any)]),
        godot: names(godotTools(any, async () => "")),
        godot_check: names(godotProjectCheckTools(() => undefined)),
        collab: names(collabPacketTools()),
        uefn: names(uefnTools()),
        game_find: names([gameFindTool(async () => [], () => undefined)]),
        texture_audit: names([gameTextureAuditTool(() => undefined)]),
        workspace: names([gameWorkspaceTool(async () => [], () => undefined)]),
        team_settings: ["game_dev_team_settings"],
        material_graph: names([materialGraphTool(any)]),
        model_bones: names([modelBonesTool(factory(any))]),
        model_subdivide: names([modelSubdivideTool(factory(any))]),
        model_origin: names([modelOriginTool(factory(any))]),
        model_uv: names([modelUvTool(factory(any))]),
        model_unwrap: names([modelUnwrapTool(factory(any))]),
        model_clean: names([modelCleanTool(factory(any))]),
        model_lod: names([modelLodTool(factory(any))]),
        model_solidify: names([modelSolidifyTool(factory(any))]),
        model_collision: names([modelCollisionTool(factory(any))]),
        mods: names(modTools("/made-up")),
        unity: names(unityTools(any, "/made-up", async () => "", () => [], async () => undefined)),
        unreal: names(unrealTools({}, "/made-up", any, () => {}, () => [])),
        unreal_levels: names(unrealLevelTools({ phones: () => [], projectDir: () => undefined })),
        unreal_build: names(unrealBuildTools({})),
        unreal_check: names(unrealProjectCheckTools(() => undefined)),
        level_design: names(levelDesignTools({ unityProject: () => undefined, unrealProjectDir: () => undefined })),
        android_phone: names(androidPhoneTools()),
      },
    });
    cases.push({
      fn: "notes",
      in: null,
      out: {
        UNITY_NOTE, UNREAL_NOTE, GODOT_NOTE, GODOT_IDLE_NOTE, MOD_NOTE, VERSE_NOTE, WORKSPACE_NOTE, MATERIAL_GRAPH_NOTE, MODEL_BONES_NOTE, MODEL_SUBDIVIDE_NOTE,
        MODEL_ORIGIN_NOTE, MODEL_UV_NOTE, MODEL_UNWRAP_NOTE, MODEL_CLEAN_NOTE, MODEL_LOD_NOTE, MODEL_SOLIDIFY_NOTE, MODEL_COLLISION_NOTE, LEVEL_NOTE, BUILD_RESEARCH_NOTE,
        PHONE_NOTE: phoneNote(chosenPhones([phone], [])),
      },
    });
    const settings = gameTools({ deps: { config: { unity: { projects: [] } }, plugins: { fileOf: () => undefined }, outputsDir: "/made-up" } as never, unityInChat: false, unreal: {}, unrealEngines: false, jobs: () => any, refresh: () => {}, chatModel: () => undefined }).tools.find((t) => t.spec.name === "game_dev_team_settings")!;
    return settings.run({}, any).then((result) => {
      cases.push({ fn: "team_settings", in: null, out: { risk: settings.risk, spec: settings.spec, result } });
      if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("chat_tools_games_set", cases);
      assert.deepEqual(readGolden("chat_tools_games_set").map((v: unknown) => JSON.stringify(v)), cases.map((v) => JSON.stringify(v)));
    });
  } finally {
    Object.assign(process.env, before);
    rmSync(home, { recursive: true, force: true });
  }
});
