import assert from "node:assert/strict";
import test from "node:test";
import { LEVEL_NOTE, levelDesignTools, levelWrites, type LevelDesignDeps } from "./level-design-tools.js";
// @ts-expect-error plain JavaScript without types
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

/** The files are joined with the platform's separator; the fixture has `/`. */
const slashed = <T>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll("\\\\", "/")) as T;

const unity = (id: string, name: string, x: number, z: number, o: Record<string, unknown> = {}) => ({ id, name, parent: "0", position: [x, 0.5, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1], components: [], active: true, ...o });
const actor = (id: string, x: number, y: number, z: number, o: Record<string, unknown> = {}) => ({ id, name: id, class: "StaticMeshActor", position: [x, y, z], rotation: [0, 0, 0, 1], scale: [1, 1, 1], mesh: "/Game/Props/SM_Crate.SM_Crate", ...o });
const scene = [
  unity("1", "Ground", 0, 0, { look: { builtin: "plane" }, position: [0, 0, 0], scale: [4, 1, 4] }),
  ...[0, 1, 2].map((i) => unity(String(10 + i), `Crate (${i})`, 30 + i, 30, { look: { builtin: "cube" } })),
  unity("21", "ארגז", 30, 30.2, { look: { builtin: "cube" }, position: [30, 3, 30.2] }),
];
const many = Array.from({ length: 30 }, (_, i) => unity(String(100 + i), `Box (${i})`, 40, 40, { look: { builtin: "cube" }, position: [40, 9, 40] }));
const actors = [actor("Floor", 0, 0, -10, { scale: [40, 40, 0.2], mesh: "/Engine/BasicShapes/Cube.Cube" }), actor("Crate_1", 5000, 3000, 50), actor("Crate_2", 5100, 3000, 50, { scale: undefined, rotation: undefined })];

/** The engines of one case; `env` is plain data, so the Rust test builds the same. */
type Env = { unity?: string; unreal?: string; objects?: unknown[]; scenes?: string[]; levels?: string[]; noRead?: boolean; readError?: string; noQueue?: boolean; bridge?: { connected?: boolean; available?: boolean; read?: unknown; project?: string; moved?: unknown; spawned?: unknown } };
function deps(env: Env, calls: unknown[][]): LevelDesignDeps {
  const b = env.bridge;
  return {
    unityProject: () => env.unity,
    unrealProjectDir: () => env.unreal,
    ...(env.noRead ? {} : { readUnity: async () => { if (env.readError) throw new Error(env.readError); return { objects: env.objects as never }; } }),
    unityScenes: async () => env.scenes ?? [],
    ...(env.noQueue ? {} : { queueUnity: async (p: string, s: string, moves: unknown[]) => { calls.push(["queue", p, s, moves]); return { queued: moves.length, waiting: moves.length + 1 }; } }),
    unrealLevels: async () => env.levels ?? [],
    ...(b ? { bridge: {
      connected: !!b.connected,
      available: !!b.available,
      standIn: async () => b.read,
      keptStandIn: async () => b.read,
      moveActors: async (s: string, moves: unknown[]) => { calls.push(["move", s, moves]); return b.moved; },
      request: async (cmd: string, payload: unknown) => { calls.push(["request", cmd, payload]); return b.spawned; },
      project: async () => b.project,
      enqueue: async (edit: Record<string, unknown>) => { calls.push(["enqueue", { ...edit, baseAt: "NOW" }]); },
      scheduleSync: () => undefined,
    } as never } : {}),
  };
}

const u: Env = { unity: "/p/u", objects: scene, scenes: ["Assets/Main.unity"] };
const live: Env = { unreal: "/p/r", levels: ["/Game/Maps/Arena"], bridge: { connected: true, available: true, read: { actors }, project: "R", moved: { moved: 2, clashes: ["a", "b"], missing: ["c"], saved: false }, spawned: { spawned: 1, missing: ["/Game/x"] } } };
const off: Env = { ...live, bridge: { ...live.bridge, connected: false, moved: { moved: 1, clashes: [], missing: [], saved: true } } };
const grid = { source: "Crate", count: 4, pattern: "grid", center: [0, 0], spacing: 3, yaw: 90, seed: 1 };
const nudge = { objects: [{ name: "Crate (1)", offset: [1, 0, 0], rotate: 45, scale: 1.5 }, { name: "ארגז", position: [5, 0.5, 5] }] };
const unrealNudge = { objects: [{ name: "Crate_1", offset: [1, 0, 0], rotate: -90 }, { name: "Crate_2", scale: 2 }] };
const spawn = { source: "Crate", count: 4, pattern: "line", from: [0, 0], to: [9, 0] };

const inputs: Array<[string, Env, Record<string, unknown>]> = [];
const add = (tools: string[], env: Env, input: Record<string, unknown> = {}) => { for (const t of tools) inputs.push([t, env, input]); };
add(["level_describe"], u);
add(["level_describe"], u, { filter: "  crate " });
add(["level_describe"], u, { filter: "ארגז", engine: "unity" });
add(["level_check"], u);
add(["level_check"], u, { bounds: { min: [-1, -1], max: [1, 1] }, tolerance: "-2" });
add(["level_check"], { ...u, objects: [...scene, ...many] }, { bounds: { min: [0, 0], max: [0, 1] }, tolerance: 0.1 });
add(["level_arrange"], u, grid);
add(["level_arrange"], u, { source: "Nothing", count: 2 });
add(["level_arrange", "level_move"], u, {});
add(["level_move"], u, nudge);
add(["level_move"], u, { objects: [{ name: "Crate (1)", offset: [1, 0, 0] }] });
add(["level_move"], { ...u, noQueue: true }, nudge);
add(["level_describe", "level_move"], { ...u, noRead: true }, nudge);
add(["level_describe"], { ...u, readError: "broken file" });
add(["level_describe"], {});
add(["level_describe"], { unity: "/p/u", unreal: "/p/r" });
add(["level_describe"], u, { engine: "unreal" });
add(["level_describe"], live, { engine: "unity" });
for (const s of [" Assets/Main.unity ", "Packages/a/b.UNITY", "Assets/../x.unity", "Assets/x.scene", 5 as never]) add(["level_describe"], u, { scene: s });
for (const s of ["/Game/Maps/Arena.Arena", "/Game/Maps/..", "/Game/../x", "/Game/", "/Game/Maps/a*b", "/Game/מפה", `/Game/${"a".repeat(301)}`]) add(["level_describe"], live, { level: s });
add(["level_describe"], { ...u, scenes: [] });
add(["level_describe"], { ...u, scenes: Array.from({ length: 33 }, (_, i) => `Assets/${i}.unity`) });
add(["level_describe"], { ...live, levels: [] });
add(["level_describe"], { ...live, levels: ["/Game/A", "/Game/B"] });
add(["level_describe", "level_check"], live);
add(["level_describe"], { ...live, bridge: undefined });
add(["level_describe"], { ...live, bridge: { connected: true, available: true } });
add(["level_describe"], { ...live, bridge: { connected: true, read: { actors: [actor("H", 0, 0, 0, { position: undefined })] } } });
add(["level_move"], live, unrealNudge);
add(["level_move"], off, unrealNudge);
add(["level_move"], { ...off, bridge: { ...off.bridge, available: false } }, unrealNudge);
add(["level_arrange"], live, spawn);
add(["level_arrange"], off, spawn);
add(["level_arrange"], { ...off, bridge: { ...off.bridge, project: undefined } }, spawn);

async function cases() {
  const out: unknown[] = [];
  const tools = levelDesignTools({ unityProject: () => undefined, unrealProjectDir: () => undefined });
  out.push({ kind: "specs", note: LEVEL_NOTE, tools: tools.map((t) => ({ ...t.spec, risk: t.risk, ask: (t as { askFirst?: (i: unknown) => string }).askFirst?.({}) ?? null })) });
  for (const [tool, env, input] of inputs) {
    const calls: unknown[][] = [];
    const t = levelDesignTools(deps(env, calls)).find((x) => x.spec.name === tool)!;
    const preview = t.preview ? await t.preview(input, {} as never) : null;
    const output = (await t.run(input, {} as never)).output;
    out.push({ kind: "run", tool, env, input, preview, output, calls });
  }
  const dirs = [{}, { unity: "/p/u" }, { unreal: "/p/r" }, { unity: "/p/u", unreal: "/p/r" }];
  const asked = [{}, { scene: "Assets/Main.unity" }, { scene: "Assets//./x.unity" }, { scene: "Assets/../x.unity" }, { scene: "/Game/Maps/Arena.Arena" }, { level: "/Game/none" }, { engine: "unity" }, { engine: "unreal", scene: "שלום" }, { engine: "unity", scene: "x" }];
  for (const d of dirs) for (const input of asked) out.push(slashed({ kind: "writes", input, ...d, out: levelWrites(input, d, (dir, level) => (level.endsWith("none") ? undefined : `${dir}/Content${level.slice(5)}.umap`)) ?? null }));
  return out;
}

test("level design tools (part 2) match the golden cases", async () => {
  const made = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("level_design_tools_2", made);
  assert.deepEqual((readGolden("level_design_tools_2") as unknown[]).map((c) => JSON.stringify(c)), made.map((c) => JSON.stringify(c)));
});
