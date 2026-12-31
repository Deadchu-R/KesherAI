import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentTool, ToolContext } from "@kesher/agent";
import type { BrowserBridge } from "./browser-bridge.js";
// @ts-expect-error the golden helper is plain JavaScript with JSDoc
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { FAB_NOTE, fabListings, fabSearchPath, fabTools, type FabQuery } from "./fab-tools.js";
import { CORE_NODES, FIX_NODES, TILING_NODES, encodePng, readPicture, seamScore } from "./pbr-flow.js";
import { PBR_NOTE, SET_MAPS, pbrTools, type PbrToolDeps } from "./pbr-tools.js";

const listingReply = {
  results: [
    { uid: "cliffs-1", title: " צוקים ", user: { sellerName: "חנות" }, startingPrice: { price: 0 }, ratings: { averageRating: 4.25, total: 120 }, listingType: "3d-model" },
    { uid: "x", title: "Too short" },
    { id: "coins-2", name: "Coins", seller: { name: "Asset Shop" }, price: { amount: 19.99, currencyCode: "USD" } },
    { uid: "wood-3", title: "Wood" },
    "junk",
  ],
};

const searchInputs = [
  {},
  { query: "rock cliff", free: true, engine: " UNREAL-ENGINE ", type: "3d-model", sort: "rating", count: 50 },
  { query: " צוקים + מים&*~ ", engine: "bad&evil=1", type: "../a", sort: "newest", count: 0 },
  { query: [true, "עץ"], free: "false", engine: 12, type: {}, sort: "price", count: "2.5" },
  { query: "x".repeat(120) + "צ", sort: {}, count: -2 },
];

interface BrowserScenario {
  pane?: boolean;
  reply?: unknown;
  error?: string;
}

interface PbrScenario {
  texture?: boolean;
  generate?: boolean;
  allowed?: boolean;
  installed?: boolean;
  nodes?: readonly string[];
  checkpoints?: string[];
  active?: string;
  picture?: "seam" | "flat" | "unreadable" | "none";
  generated?: { output: string; assetIds?: string[] };
  remover?: boolean;
  missingAsset?: boolean;
}

function metadata(tools: AgentTool[]) {
  return tools.map(({ risk, spec }) => ({ risk, spec }));
}

function context(trace: unknown[]): ToolContext {
  return {
    signal: new AbortController().signal,
    recordChange: () => undefined,
    jobProgress: ({ phase, step, steps }) => void trace.push(["progress", phase, step, steps]),
  };
}

async function run(tool: AgentTool, input: Record<string, unknown>, ctx: ToolContext) {
  try {
    return { result: await tool.run(input, ctx) };
  } catch (error) {
    assert.ok(error instanceof Error);
    return { error: error.message };
  }
}

function browser(scenario: BrowserScenario, trace: unknown[]) {
  const bridge: Pick<BrowserBridge, "status" | "call"> = {
    status: () => ({ pane: scenario.pane ?? true, connected: true, extension: false, extensionCdp: false }),
    async call<T>(operation: string, input: unknown): Promise<T> {
      trace.push([operation, input]);
      if (scenario.error) throw new Error(scenario.error);
      return scenario.reply as T;
    },
  };
  return fabTools(bridge as BrowserBridge);
}

const pictures = {
  flat: encodePng(8, 8, 3, new Uint8Array(8 * 8 * 3).fill(127)),
  seam: encodePng(8, 8, 3, Uint8Array.from({ length: 8 * 8 * 3 }, (_, i) => Math.floor(i / 3) % 8 * 30)),
  unreadable: new Uint8Array([0]),
};

function pbr(scenario: PbrScenario, trace: unknown[]) {
  let saved = 0;
  const asset = (id: string, mimeType = "image/png") => ({ id, kind: "image" as const, mimeType, createdAt: "2000-01-01T00:00:00.000Z" });
  const deps: PbrToolDeps = {
    assets: {
      async save(_data, mimeType, extra) {
        trace.push(["save", extra?.sourceModelId, extra?.meta]);
        return asset(`asset-${++saved}`, mimeType);
      },
      async get(id) {
        trace.push(["get", id]);
        return scenario.missingAsset ? undefined : { asset: asset(id), data: Buffer.from(pictures.flat) };
      },
    },
  };
  if (scenario.texture) {
    deps.activeCheckpoint = () => scenario.active;
    deps.comfy = {
      state: () => ({ allowed: scenario.allowed ?? true, installed: scenario.installed ?? true }),
      async nodes() {
        assert.ok(scenario.nodes);
        return new Set(scenario.nodes);
      },
      async checkpoints() {
        assert.ok(scenario.checkpoints);
        return scenario.checkpoints;
      },
      async run(build, _signal, progress) {
        const graph = await build(async (data) => {
          assert.deepEqual(data, pictures.seam);
          return "seam.png";
        });
        const fix = graph["10"]?.class_type === "LoadImage";
        const checkpoint = graph["1"]!.inputs.ckpt_name;
        const count = Number(graph["5"]?.inputs.batch_size ?? 1);
        if (fix) {
          trace.push(["fix", checkpoint, graph["10"]!.inputs.image]);
        } else {
          trace.push(["albedo", checkpoint, count, graph["2"]?.class_type === "SeamlessTile"]);
        }
        progress?.({ phase: "sampling", step: 1, steps: 2 });
        const picture = fix ? "flat" : scenario.picture ?? "flat";
        return picture === "none" ? [] : Array.from({ length: fix ? 1 : count }, () => ({
          data: pictures[picture], mimeType: "application/octet-stream", filename: "picture.PNG",
        }));
      },
    };
  }
  if (scenario.generate) {
    deps.generate = {
      risk: "safe",
      spec: { name: "generate_image", description: "", inputSchema: {} },
      async run(input) {
        trace.push(["generate", input]);
        return scenario.generated ?? { output: "image made", assetIds: ["original"] };
      },
    };
  }
  if (scenario.remover) {
    deps.removeBackground = () => ({
      ready: () => true,
      async remove(data) {
        assert.deepEqual(data, Buffer.from(pictures.flat));
        trace.push(["remove"]);
        return Buffer.from(pictures.flat);
      },
    });
  }
  return pbrTools(deps);
}

const browserRuns: Array<[string, Record<string, unknown>, BrowserScenario]> = [
  ["fab_search", {}, { pane: false }],
  ["fab_search", {}, { reply: { status: 403 } }],
  ["fab_search", searchInputs[3]!, { reply: { status: 429 } }],
  ["fab_search", { query: "עץ" }, { reply: { status: "200" } }],
  ["fab_search", {}, { reply: { status: 200, json: { items: [] } } }],
  ["fab_search", searchInputs[2]!, { reply: { status: 200, json: listingReply } }],
  ["fab_search", { query: 4 }, { error: "Bridge closed" }],
  ["fab_open", {}, {}],
  ["fab_open", { uid: { value: "cliffs-1" } }, {}],
  ["fab_open", { uid: "צוקים" }, {}],
  ["fab_open", { uid: 1234 }, { reply: {} }],
  ["fab_open", { uid: "cliffs-1" }, { reply: { title: "צוקים", text: "א".repeat(6001) } }],
];

const pbrRuns: Array<[string, Record<string, unknown>, PbrScenario]> = [
  ["make_pbr_texture", {}, {}],
  ["make_pbr_texture", { prompt: "עץ" }, { allowed: false }],
  ["make_pbr_texture", { prompt: "wood" }, { installed: false }],
  ["make_pbr_texture", { prompt: "wood" }, { nodes: ["KSampler"] }],
  ["make_pbr_texture", { prompt: "wood" }, { checkpoints: ["ace_step.safetensors"] }],
  ["make_pbr_texture", { prompt: "wood" }, { picture: "none" }],
  ["make_pbr_texture", { prompt: true, count: {} }, { picture: "unreadable" }],
  ["make_pbr_texture", { prompt: "old red brick wall" }, { picture: "seam" }],
  ["make_pbr_texture", { prompt: "old red brick wall" }, { picture: "seam", nodes: CORE_NODES }],
  ["make_pbr_texture", { prompt: " אבן עם טחב ", name: "אבן", count: "6" }, { nodes: [...CORE_NODES, ...TILING_NODES], active: "base.safetensors" }],
  ["make_ui_sprite", {}, {}],
  ["make_ui_sprite", { prompt: true, size: {} }, {}],
  ["make_ui_sprite", { prompt: "מטבע זהב", size: "512" }, { remover: true }],
  ["make_ui_sprite", { prompt: "gold coin" }, { generated: { output: "No picture" } }],
  ["make_ui_sprite", { prompt: "gold coin" }, { remover: true, missingAsset: true }],
];

test("Fab and PBR tools match the Rust identity fixture", async () => {
  const cases: unknown[] = [
    { name: "FAB_NOTE", want: FAB_NOTE },
    { name: "PBR_NOTE", want: PBR_NOTE },
    { name: "SET_MAPS", want: SET_MAPS },
    ...searchInputs.map((input) => ({ name: "fabSearchPath", input, want: fabSearchPath(input as FabQuery) })),
    ...[{}, null, ["wrong type"], { results: "wrong type", items: listingReply.results }, listingReply,
      { results: null, listings: [{ id: "wall-1", name: "קיר", rating: { averageRating: 4.75, total: 0 }, isFree: true }] },
    ].map((input) => ({ name: "fabListings", input, want: fabListings(input) })),
    { name: "fabTools", want: metadata(browser({}, [])) },
    ...[{}, { texture: true }, { generate: true }, { texture: true, generate: true }]
      .map((scenario) => ({ name: "pbrTools", scenario, want: metadata(pbr(scenario, [])) })),
  ];
  for (const [name, input, scenario] of browserRuns) {
    const trace: unknown[] = [];
    const tool = browser(scenario, trace).find((tool) => tool.spec.name === name)!;
    const ctx = context(trace);
    const preview = await tool.preview?.(input, ctx);
    const scope = await tool.scopeOf?.(input, ctx);
    const result = await run(tool, input, ctx);
    cases.push({ name, input, scenario, want: { ...result, preview, scope, trace } });
  }
  const scores = { flat: seamScore(readPicture(pictures.flat)!), seam: seamScore(readPicture(pictures.seam)!) };
  for (const [name, input, options] of pbrRuns) {
    const texture = name === "make_pbr_texture";
    const scenario = {
      ...(texture && {
        nodes: [...CORE_NODES, ...FIX_NODES],
        checkpoints: ["ace_step.safetensors", "base.safetensors", "modelXL.safetensors"],
      }),
      ...options,
      texture,
      generate: name === "make_ui_sprite",
    };
    const trace: unknown[] = [];
    const tool = pbr(scenario, trace)[0]!;
    const result = await run(tool, input, context(trace));
    assert.ok("result" in result, JSON.stringify(result));
    cases.push({ name, input, scenario, ...(scenario.texture && { scores }), want: { ...result, trace } });
  }
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("fab_tools", cases);
  assert.equal(JSON.stringify(readGolden("fab_tools")), JSON.stringify(cases));
});
