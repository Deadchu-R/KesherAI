/**
 * Golden cases for games/bp_ops.rs (K141's shared graph operations). Also writes games/bp_common.json, the data the Rust
 * side takes from unreal-bp.ts: the common nodes and the engine classes' parents.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { applyBpOps, bpNodeTemplate, COMMON_BP_ACTIONS, type BpDoc, type BpOp } from "../../../packages/shared/src/unreal-bp.js";
import { writeGolden } from "../golden.mjs";

const nodes = COMMON_BP_ACTIONS.filter((a) => a.type !== "cast").map((a) => {
  const t = bpNodeTemplate({ type: a.type, function: a.function, event: a.event, macro: a.macro }, { variables: [] });
  return { type: a.type, function: a.function, event: a.event, macro: a.macro, title: a.title, class: t.class, pins: t.pins };
});
const source = readFileSync(new URL("../../../packages/shared/src/unreal-bp.ts", import.meta.url), "utf8");
const table = /const CLASS_PARENT: Record<string, string> = \{([\s\S]*?)\n\};/.exec(source)![1]!;
const classParents = Object.fromEntries([...table.matchAll(/(\w+): "(\w+)"/g)].map((m) => [m[1]!, m[2]!]));
writeFileSync(new URL("../../../apps/kesherd/crates/kesher-core/src/games/bp_common.json", import.meta.url), `${JSON.stringify({ nodes, parents: classParents })}\n`);

const pin = (name: string, dir: "in" | "out", type: string, more: object = {}) => ({ name, dir, type, ...more });
const node = (id: string, cls: string, x: number, y: number, pins: ReturnType<typeof pin>[], more: object = {}) => ({ id, title: id, class: cls, x, y, pins, ...more });
const doc: BpDoc = {
  path: "/Game/BP_Door.BP_Door",
  name: "BP_Door",
  variables: [{ name: "IsOpen", type: "bool" }, { name: "Health", type: "real" }, { name: "Foes", type: "object:Pawn", ptype: "object:Pawn[]" }],
  graphs: [
    {
      name: "EventGraph",
      kind: "event",
      nodes: [
        node("E1", "K2Node_Event", 0, 0, [pin("then", "out", "exec", { links: ["B1:execute"] })]),
        node("B1", "K2Node_IfThenElse", 300, 0, [pin("execute", "in", "exec", { links: ["E1:then"] }), pin("Condition", "in", "bool", { default: "true", links: ["G1:IsOpen"] }), pin("then", "out", "exec", { label: "True", links: ["P1:execute"] }), pin("else", "out", "exec", { label: "False" })]),
        node("G1", "K2Node_VariableGet", 100, 200, [pin("IsOpen", "out", "bool", { links: ["B1:Condition"] })], { variable: "IsOpen" }),
        node("P1", "K2Node_CallFunction", 600, 0, [pin("execute", "in", "exec", { links: ["B1:then"] }), pin("then", "out", "exec"), pin("InString", "in", "string", { label: "In String", default: "Hello" }), pin("Count", "out", "int"), pin("Who", "out", "object:BP_Enemy_C")], { function: "KismetSystemLibrary:PrintString" }),
        node("C1", "EdGraphNode_Comment", 0, -100, [], { width: 500, height: 300, comment: "note", extra: { kept: 1 } }),
      ],
    },
    { name: "Open", kind: "function", nodes: [node("F1", "K2Node_FunctionEntry", 0, 0, [pin("then", "out", "exec")]), node("F2", "K2Node_FunctionResult", 400, 0, [pin("execute", "in", "exec")])] },
  ],
};

// A seeded generator, so the file is the same on every run.
let seed = 7;
const rnd = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const one = <T>(list: T[]): T => list[rnd(list.length)]!;

const ids = () => one(["E1", "B1", "G1", "P1", "C1", "F1", "$a", "$b", "$c", "new-6", "new-7", "new-8", "nope"]);
const pins = () => one(["then", "execute", "exec", "else", "True", "condition", "InString", "In String", "IsOpen", "Count", "Who", "Object", "A", "B", "ReturnValue", "Array", "Array Element", "Loop Body", "Target", "AsActor", "none"]);
const kinds = [...new Set(COMMON_BP_ACTIONS.map((a) => a.type))];
const add = (): BpOp => {
  const a = one([...COMMON_BP_ACTIONS]);
  const ref = one(["$a", "$b", "$c"]);
  const at = { x: one([0, 250.5, -3.5, "40", "x", null]), y: one([0, 100, 900]) };
  switch (rnd(6)) {
    case 0:
      return { op: "add", type: one(["get", "set"]), variable: one(["IsOpen", "Health", "Foes", "Nope"]), ref, ...at };
    case 1:
      return { op: "add", type: one(["custom_event", "timeline", "comment_box"]), name: one(["Boom", "bad name", "T_1", undefined]), text: one(["", "כותרת 😀", undefined]), width: one([10, 900, "99999", undefined]), ref, ...at };
    case 2:
      return { op: "add", type: one(["call", "event", "macro"]), function: one(["MyLib:K2_DoThing", "GetHPNow", undefined]), event: one(["ReceiveHit", "ReceiveBeginPlay"]), macro: one(["My_LoopX", "ForEachLoop"]), ref, ...at };
    case 3:
      return { op: "add", type: "cast", class: one(["Actor", "Pawn", "/Game/BP_Enemy.BP_Enemy_C", "PointLight"]), ref, id: one(["E1", "kept", undefined]) };
    case 4:
      return { op: "add", type: "call", function: "X:Y", ref, pins: [pin("execute", "in", "exec"), { name: "V", type: "int", default: 3, label: "" }, { dir: "out" }] };
    default:
      return { op: "add", type: a.type, function: a.function, event: a.event, macro: a.macro, class: a.class, ref, ...at };
  }
};
const step = (): BpOp => {
  switch (rnd(14)) {
    case 0:
    case 1:
    case 2:
      return add();
    case 3:
    case 4:
    case 5:
    case 6:
      return { op: "connect", from: { node: ids(), pin: pins() }, to: { node: ids(), pin: pins() } };
    case 7:
      return { op: "disconnect", node: ids(), pin: pins(), ...(rnd(3) ? {} : { link: one(["B1:execute", "G1:IsOpen", "no:pe"]) }) };
    case 8:
      return { op: "set", node: ids(), pin: pins(), value: one(["TRUE", "false", "12", "-4", "1.5", "abc", " 7 ", "", "0x10"]) };
    case 9:
      return { op: "delete", node: ids() };
    case 10:
      return { op: "move", node: ids(), x: one([10.5, -10.5, "7", undefined]), y: one([0, "zz"]) };
    case 11:
      return { op: one(["resize", "comment"]), node: ids(), width: one([1, 700, undefined]), text: one(["", "hi", undefined]), color: one(["FF0000", undefined]) };
    case 12:
      return { op: "collapse", name: one(["DoIt", "Open", "bad name", "Two"]), nodes: [ids(), ids(), ids(), one(["P1", "B1", "G1"])] };
    default:
      return one([{ op: "nope" }, {}, { op: "connect" }, { op: "add" }, { op: "add", type: one(kinds) }]);
  }
};

const parents = { BP_Enemy: "Character" };
const run = (graph: string, ops: BpOp[], d: BpDoc = doc) => {
  // The cases go through JSON, as a request's operations would (no undefined members).
  const input = JSON.parse(JSON.stringify({ doc: d, graph, ops, parents })) as { doc: BpDoc; graph: string; ops: BpOp[]; parents: Record<string, string> };
  return { in: input, out: applyBpOps(input.doc, input.graph, input.ops, { parents: input.parents }) };
};
const cases = [
  run("EventGraph", [{ op: "collapse", name: "PrintIt", nodes: ["B1", "P1", "G1", "C1"] }]),
  run("EventGraph", [{ op: "collapse", name: "Pure", nodes: ["G1"] }]),
  run("Missing", [{ op: "delete", node: "F1" }, { op: "add", type: "timeline", name: "T" }]),
  run("x", [{ op: "add", type: "branch" }], { ...doc, graphs: [] }),
  ...Array.from({ length: 130 }, () => run(one(["EventGraph", "EventGraph", "EventGraph", "Open"]), Array.from({ length: 2 + rnd(9) }, step))),
];
writeGolden("bp-ops", cases);
