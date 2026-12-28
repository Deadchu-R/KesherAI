/**
 * Golden cases for figma_umg.rs (GE1.2): figma-umg.ts and graph-edit.ts. Made-up frames and graphs only. The model,
 * the bridge and the graph helpers graph-edit.ts imports are replaced by small stand-ins the Rust test has too.
 */
import { registerHooks } from "node:module";
import { writeGolden } from "../golden.mjs";

const g = globalThis as unknown as { model: string; run: (path: string, opts: { seconds: number; place: boolean }) => unknown };
const data = (code: string) => ({ url: `data:text/javascript,${encodeURIComponent(code)}`, shortCircuit: true });
registerHooks({
  resolve(spec, context, next) {
    if (context.parentURL?.includes("graph-edit")) {
      if (spec === "./model-turn.js") return data("export const modelTurnFor = () => async () => ({ text: globalThis.model });");
      if (spec === "./unreal-bridge.js") return data("export const blueprintPrompt = () => []; export const unityPrompt = () => []; export const parseOps = (t) => { const j = JSON.parse(t); return { ops: j.ops, note: j.note }; };");
      if (spec === "./blueprint-test.js") return data("export const runBlueprintTest = async (b, path, o) => globalThis.run(path, o); export const describeRun = (r, path) => r.text + path;");
      if (spec === "@kesher/shared") return data("export const proposalItems = (doc, graph, ops) => ops.map((o) => `${graph} ${o.op}`); export const summarizeChange = (a, b) => { if (b.bad) throw new Error('no'); return { from: a.name, to: b.name }; }; export const changeLine = (c) => `changed ${c.from} to ${c.to}`; export const blueprintToCode = (n) => n; export const codeText = (n) => n.join('\\n');");
    }
    return next(spec, context);
  },
});
const { figmaToWidgetOps } = await import("../../../packages/core/src/figma-umg.js");
const { editGraph, graphTools } = await import("../../../packages/core/src/graph-edit.js");

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

type N = Record<string, unknown>;
const at = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
const paint = (r: number, gr: number, b: number, a: number, more: N = {}) => ({ type: "SOLID", color: { r, g: gr, b, a }, ...more });
const node = (id: string, type: string, name: string, more: N = {}): N => ({ id, type, name, ...more });
const children = [
  node("1", "TEXT", "Title text", { characters: "Hi ".repeat(900), style: { fontSize: 23.5, textAlignHorizontal: "CENTER" }, fills: [paint(1, 0.5, 0.2, 0.5, { opacity: 0.125 })], absoluteBoundingBox: at(10.5, 20.5, 99.5, 10.49) }),
  node("2", "TEXT", "שלום", { style: { fontSize: 0, textAlignHorizontal: "RIGHT" } }),
  node("3", "RECTANGLE", "1 box!", { fills: [{ type: "IMAGE" }], absoluteBoundingBox: at(-0.2, 0, 64.5, 32) }),
  node("4", "ELLIPSE", "dot", { fills: [paint(2, -1, 0.03125, 0.0625), paint(0, 0, 0, 1)] }),
  node("5", "STAR", "__", { fills: [paint(0, 0, 0, 1, { visible: false })] }),
  node("6", "RECTANGLE", "plain"),
  node("7", "FRAME", "empty", { children: [] }),
  node("8", "SLICE", "slice"),
  node("9", "RECTANGLE", "hidden", { visible: false }),
  node("10", "RECTANGLE", "Title text"),
  node("11", "GROUP", "x".repeat(60), { children: [node("12", "RECTANGLE", "x".repeat(60)), node("13", "RECTANGLE", "x".repeat(60))] }),
];
const boxed = node("b", "FRAME", "Row", { layoutMode: "HORIZONTAL", itemSpacing: 7.5, paddingLeft: 4, paddingTop: 0, paddingBottom: 2.5, fills: [paint(0.1, 0.2, 0.3, 1)], absoluteBoundingBox: at(0, 0, 300, 100), children: [node("c", "TEXT", "a", {}), node("d", "INSTANCE", "Col", { layoutMode: "VERTICAL", itemSpacing: 3, paddingRight: 1, children: [node("e", "VECTOR", "v", { fills: [paint(1, 1, 1, 1)] }), node("f", "LINE", "l"), node("g", "TEXT", "gone", { visible: false })] }), node("h", "TEXT", "b")] });
const root = node("r", "FRAME", "Main", { fills: [paint(0.5, 0.5, 0.5, 1)], absoluteBoundingBox: at(100, 200, 800.5, 600), children: [...children, boxed] });
for (const [frame, parent, taken, max, canvas] of [[root, "", [], 300, false], [root, "Root", ["Main", "a", "Text"], 300, true], [boxed, "Root", [], 300, false], [boxed, "", [], 300, true], [root, "", [], 3, false], [root, "P", [], 0, true], [node("z", "TEXT", "", {}), "", [], 1, false], [node("z", "SLICE", "s"), "P", [], 300, true], [node("z", "FRAME", "f", { absoluteBoundingBox: null, children: [node("y", "RECTANGLE", "r")] }), "", [], 300, false]] as const) {
  add("widgets", { frame, parent, taken, max, canvas }, figmaToWidgetOps(frame as never, parent, taken, max, canvas));
}

const graph = (name: string, more: N = {}) => ({ name, graphs: [{ name: "First", kind: "event", nodes: ["a", "b"] }, { name: "Second", nodes: ["c"] }], variables: [{ name: "v", type: "int" }], ...more });
type Scene = { kind: "unreal" | "unity"; connected: boolean; available: boolean; graphs: Array<N | string>; offline?: N[] | string; project?: string; apply?: N | string; compile?: N | string; model: string; list?: N; test?: { text: string; picture: boolean }; keep?: boolean };
const bridge = (s: Scene, log: unknown[]) => {
  const graphs = [...s.graphs];
  const take = (v: N | string | undefined) => {
    if (typeof v === "string") throw new Error(v);
    return v;
  };
  return {
    connected: s.connected,
    available: s.available,
    graph: async (path: string) => (log.push(["graph", path]), take(graphs.shift() ?? "no graph")),
    list: async () => (log.push(["list"]), s.list),
    offline: async (commands: unknown) => {
      log.push(["offline", commands]);
      if (typeof s.offline === "string" || !s.offline) throw new Error("no editor");
      return s.offline;
    },
    remember: async (path: string, v: unknown) => void log.push(["remember", path, v]),
    project: async () => (log.push(["project"]), s.project),
    enqueue: async (c: unknown) => (log.push(["enqueue", c]), { id: "q1" }),
    request: async (cmd: string, args: unknown, timeout?: number) => (log.push(["request", cmd, args, timeout ?? 0]), take(cmd === "apply" ? s.apply : s.compile)),
  };
};
const ops = [{ op: "add", ref: "$a" }, { op: "set" }];
const answer = (list: unknown[] = ops, note = "done") => JSON.stringify({ ops: list, note });
const applied = { results: [{ ok: true }, { ok: false, error: "bad pin" }], failed: 1 };
const clean = { results: [{ ok: true }, { ok: true }], failed: 0 };
const base: Scene = { kind: "unreal", connected: true, available: false, graphs: [{ graph: graph("before") }, { graph: graph("after") }], apply: clean, compile: { ok: true, messages: [] }, model: answer() };
const scenes: Array<{ scene: Scene; input: N; model: string | null }> = [
  { scene: base, input: { path: "/Game/A", request: "r".repeat(2100) }, model: "m" },
  { scene: base, input: { path: "/Game/A" }, model: null },
  { scene: { ...base, model: answer([], "") }, input: { path: "p" }, model: "m" },
  { scene: { ...base, model: answer([], "as it is") }, input: { path: "p", graph: "Second" }, model: "m" },
  { scene: base, input: { path: "p", graph: "Second", propose: true, request: "x" }, model: "m" },
  { scene: { ...base, graphs: [{ graph: { graphs: [] } }, "gone"], apply: applied, compile: { ok: false, messages: [{ severity: "Error", text: "e1" }, { severity: "warning", text: "w" }, { severity: "error", text: "e2" }] } }, input: { path: "p", ops: [{ op: "move" }] }, model: "m" },
  { scene: { ...base, compile: { ok: false, messages: [] }, graphs: [{ graph: graph("before") }, { graph: graph("after", { bad: true }) }] }, input: { path: "p" }, model: "m" },
  { scene: { ...base, compile: "no compile" }, input: { path: "p" }, model: "m" },
  { scene: { ...base, apply: "no apply" }, input: { path: "p" }, model: "m" },
  { scene: { ...base, kind: "unity", connected: false }, input: { path: "p" }, model: "m" },
  { scene: { ...base, connected: false, available: true, offline: [{ ok: true, result: clean }, { ok: true, result: { ok: true, messages: [] } }, { ok: true, result: graph("after") }] }, input: { path: "p" }, model: "m" },
  { scene: { ...base, connected: false, available: true, offline: [{ ok: true, result: applied }, { ok: false }, { ok: false }] }, input: { path: "p" }, model: "m" },
  { scene: { ...base, connected: false, available: true, offline: [{ ok: false, error: "locked" }] }, input: { path: "p" }, model: "m" },
  { scene: { ...base, connected: false, available: true, offline: [] }, input: { path: "p" }, model: "m" },
  { scene: { ...base, connected: false, available: true, offline: "no engine" }, input: { path: "p", request: "q" }, model: "m" },
  { scene: { ...base, connected: false, project: "Game" }, input: { path: "p" }, model: "m" },
  { scene: { ...base, graphs: ["unknown graph"] }, input: { path: "p" }, model: "m" },
];
const run = async (f: () => Promise<unknown>) => {
  try {
    return { ok: (await f()) ?? null };
  } catch (e) {
    return { error: (e as Error).message };
  }
};
for (const { scene, input, model } of scenes) {
  g.model = scene.model;
  const log: unknown[] = [];
  const tool = graphTools(scene.kind, bridge(scene, log) as never, {} as never, () => model ?? undefined).find((t) => t.spec.name.endsWith("change_graph"))!;
  const card = await tool.preview!(input, {} as never);
  const out = await run(async () => (await tool.run(input, { signal: new AbortController().signal } as never)).output);
  add("change", { scene, input, model }, { card, out, log });
  const direct: unknown[] = [];
  const edit = await run(() => editGraph(scene.kind, bridge(scene, direct) as never, {} as never, "m", { path: "p", request: "r", signal: new AbortController().signal }));
  add("edit", scene, { edit, log: direct });
}
const rows = [{ path: "/Game/A", name: "Alpha", parent: "Actor" }, { path: "/Game/B", name: "beta" }, ...Array.from({ length: 205 }, (_, i) => ({ path: `/Game/N${i}`, name: `n${i}` }))];
for (const [list, input] of [[{ project: "Game", blueprints: rows }, {}], [{ blueprints: rows, offline: true }, { filter: "AL" }], [{ project: "", blueprints: [] }, { filter: "x" }]] as const) {
  const tool = graphTools("unity", bridge({ ...base, list: list as never }, []) as never, {} as never, () => "m")[0]!;
  add("list", { list, input }, (await tool.run(input, {} as never)).output);
}
for (const found of [{ graph: graph("g") }, { graph: { graphs: [] }, offline: true }, { graph: { graphs: [{ name: "Big", nodes: ["x".repeat(9500)] }] } }]) {
  const tool = graphTools("unreal", bridge({ ...base, graphs: [found] }, []) as never, {} as never, () => "m")[1]!;
  add("read", found, (await tool.run({ path: "p" }, {} as never)).output);
}
for (const kind of ["unreal", "unity"] as const) add("specs", kind, graphTools(kind, {} as never, {} as never, () => "m").map((t) => ({ risk: t.risk, spec: t.spec })));
for (const [input, picture, keep] of [[{}, true, true], [{ path: "/Game/A", seconds: 99, place: false }, true, false], [{ seconds: "4", place: 0, path: 5 }, false, true], [{ seconds: "x" }, false, false], [{ seconds: null }, false, false]] as const) {
  let asked: unknown;
  g.run = (path, o) => (asked = { path, seconds: o.seconds, place: o.place }, { text: "t".repeat(7995), ...(picture ? { picture: Buffer.from("png") } : {}) });
  const tool = graphTools("unreal", {} as never, {} as never, () => "m", keep ? async () => "img1" : undefined)[3]!;
  const card = await tool.preview!(input, {} as never);
  const r = (await tool.run(input, { signal: new AbortController().signal } as never)) as { output: string; assetIds?: string[]; images?: unknown[] };
  add("test", { input, picture, keep }, { card, asked, output: r.output, id: r.assetIds?.[0] ?? null, pictures: r.images?.length ?? 0 });
}
writeGolden("figma-umg", cases);
