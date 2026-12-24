/**
 * Golden cases for games/vs_ops.rs and games/unity_graphs.rs (K137). Also writes games/vs_common.json, the common units
 * and their ports from unity-vs.ts.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UnityCli } from "../../../packages/core/src/unity-cli.js";
import { applyVsOps, COMMON_UNITS, unityPortsFit, unitTemplate, type VsDoc, type VsOp } from "../../../packages/shared/src/unity-vs.js";
import { writeGolden } from "../golden.mjs";

const common = COMMON_UNITS.map((u) => ({ title: u.title, type: u.type, function: u.function, pins: unitTemplate({ type: u.type, function: u.function }).pins }));
writeFileSync(new URL("../../../apps/kesherd/crates/kesher-core/src/games/vs_common.json", import.meta.url), `${JSON.stringify(common)}\n`);

const cases: unknown[] = [];
const types = ["exec", "object", "Object", "Single", "Int32", "float", "Vector2", "Vector3", "GameObject", "Transform", "Variables", "Int32[]", "IEnumerable", "IList", "String", "Boolean", "AotList"];
cases.push({ fn: "fit", types, out: JSON.stringify(types.flatMap((a) => types.map((b) => unityPortsFit(a, b)))) });

const doc: VsDoc = {
  path: "Assets/Door.asset",
  name: "Door",
  variables: [{ name: "IsOpen", type: "Boolean" }],
  graphs: [
    {
      name: "Flow",
      kind: "event",
      nodes: [
        { id: "a", title: "On Start", class: "Start", x: 0, y: 0, pins: [{ name: "trigger", dir: "out", type: "exec", links: ["b:enter"] }] },
        { id: "b", title: "If", class: "If", x: 200, y: 0, pins: [{ name: "enter", dir: "in", type: "exec", links: ["a:trigger"] }, { name: "condition", dir: "in", type: "Boolean", default: "False", links: ["c:value"] }, { name: "ifTrue", dir: "out", type: "exec" }, { name: "ifFalse", dir: "out", type: "exec" }] },
        { id: "c", title: "Get IsOpen", class: "GetVariable", x: 0, y: 200, pins: [{ name: "name", dir: "in", type: "String", default: "IsOpen" }, { name: "value", dir: "out", type: "object", links: ["b:condition"] }] },
        { id: "g", title: "note", comment: "note", class: "StickyNote", x: -10, y: -10, width: 300, height: 100, pins: [] },
      ],
    },
    { name: "States", kind: "function", nodes: [{ id: "s", title: "Any State", class: "AnyState", x: 0, y: 0, pins: [{ name: "in", dir: "in", type: "exec" }, { name: "out", dir: "out", type: "exec" }] }] },
  ],
};

// A seeded generator, so the file is the same on every run.
let seed = 11;
const rnd = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const one = <T>(list: readonly T[]): T => list[rnd(list.length)]!;
const ids = () => one(["a", "b", "c", "g", "s", "$a", "$b", "new-5", "new-6", "new-7", "nope", undefined]);
const pins = () => one(["trigger", "enter", "exit", "condition", "ifTrue", "name", "value", "input", "output", "in", "out", "a", "sum", "message", "target", "none", undefined]);
const add = (): VsOp => {
  const u = one([...COMMON_UNITS]);
  const at = { x: one([0, 250.5, "40", "x", null]), y: one([0, 100]), ref: one(["$a", "$b", undefined]) };
  switch (rnd(8)) {
    case 0:
      return { op: "add", type: one(["get", "set"]), variable: one(["IsOpen", "", undefined]), ...at };
    case 1:
      return { op: "add", type: one(["group", "comment_box", "sticky"]), text: one(["", "כותרת 😀".repeat(30), undefined]), name: one(["N", undefined]), width: one([10, 900, "99999", undefined]), ...at };
    case 2:
      return { op: "add", type: one(["state", "super_state", "any_state", "flow_state", ""]), name: one(["Idle", undefined]), ...at };
    case 3:
      return { op: "add", type: one(["literal", "custom_event"]), valueType: one(["int", "Vector3", "Color", undefined]), value: one([3, "x", null, undefined]), name: one(["Boom", undefined]), ...at };
    case 4:
      return { op: "add", type: one(["call", "unit", "event", "branch", "OnTriggerStay", "fooBar_baz"]), function: one(["UnityEngine.Debug:Log", "A.B:get_name", "A.B:size", "A.B:Run", "", undefined]), unit: one(["If", "OnDisable", "Once", undefined]), event: one(["Update", undefined]), ...at };
    default:
      return { op: "add", type: u.type, function: u.function, ...at };
  }
};
const op = (): VsOp => {
  switch (rnd(10)) {
    case 0:
    case 1:
      return add();
    case 2:
      return { op: one(["delete", "move", "resize"]), node: ids(), x: one([5, "7", null, undefined]), width: one([10, 500, undefined]) };
    case 3:
      return { op: "comment", node: ids(), text: one(["hello", "", undefined]) };
    case 4:
      return { op: "set", node: ids(), pin: pins(), value: one(["1", true, null, undefined, "Health"]) };
    case 5:
      return { op: one(["disconnect", "nothing"]), node: ids(), pin: pins() };
    default:
      return rnd(8) ? { op: "connect", from: { node: ids(), pin: pins() }, to: { node: ids(), pin: pins() } } : { op: "connect" };
  }
};
for (let i = 0; i < 160; i++) {
  const graph = one(["Flow", "Flow", "Flow", "States", "None"]);
  const ops = JSON.parse(JSON.stringify(Array.from({ length: 1 + rnd(12) }, op))) as VsOp[];
  cases.push({ fn: "ops", graph, ops, out: JSON.stringify(applyVsOps(doc, graph, ops)) });
}
cases.push({ fn: "ops", graph: "x", doc: { path: "p", graphs: [] }, ops: [{ op: "add" }], out: JSON.stringify(applyVsOps({ path: "p", graphs: [] } as never, "x", [{ op: "add" }])) });
cases.push({ fn: "doc", doc });

// The page with Unity closed.
const root = realpathSync(mkdtempSync(join(tmpdir(), "vs-")));
const project = join(root, "My Game!");
mkdirSync(join(project, "Assets"), { recursive: true });
writeFileSync(join(project, "Assets", "Door.asset"), "x");
utimesSync(join(project, "Assets", "Door.asset"), new Date(0), new Date(0));
const cli = new UnityCli({ projects: [project], active: project }, async () => {}, async () => ({ code: 0, stdout: '{"success":false}', stderr: "" }), join(root, "data"));
const mask = (s: string) => s.replaceAll(root, "ROOT").replace(/new-[0-9a-f]{8}/g, "new-ID");
const path = "Assets/Door.asset";
const step = async (name: string, fn: () => unknown, more: object = {}) => {
  let said: unknown;
  try {
    said = (await fn()) ?? null;
  } catch (e) {
    said = `error: ${(e as Error).message}`;
  }
  cases.push({ fn: "step", name, ...more, said: mask(JSON.stringify(said)) });
};
const edits = [
  { op: "add", type: "If", ref: "if", x: 400 },
  { op: "connect", from: { node: "b", pin: "ifTrue" }, to: { node: "if", pin: "enter" } },
  { op: "delete", node: "nope" },
];
await step("check none", () => cli.checkSaved(path));
await step("edit unsaved", () => cli.enqueueEdit(path, "Flow", edits));
const cache = (cli as unknown as { cacheDir(f: string): string }).cacheDir(project);
mkdirSync(join(cache, "graphs"), { recursive: true });
writeFileSync(join(cache, "graphs", `${createHash("sha256").update(path).digest("hex").slice(0, 24)}.json`), JSON.stringify({ graph: doc, savedAt: "2026-01-30T00:00:00.000Z" }));
await step("graph", () => cli.graph(path));
await step("edit", () => cli.enqueueEdit(path, "Flow", edits), { ops: edits });
await step("graph edited", () => cli.graph(path));
await step("check", () => cli.checkSaved(path));
await step("undo", () => cli.undoQueued(path));
await step("undo none", () => cli.undoQueued(path));
await step("redo", () => cli.undoQueued(path, true));
await step("redo none", () => cli.undoQueued(path, true));
utimesSync(join(project, "Assets", "Door.asset"), new Date("2026-02-01"), new Date("2026-02-01"));
await step("check stale", () => cli.checkSaved(path));
rmSync(root, { recursive: true, force: true });
writeGolden("games-vs-ops", cases);
console.log(cases.length);
process.exit(0);
