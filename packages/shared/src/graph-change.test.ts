import assert from "node:assert/strict";
import test from "node:test";
import { acceptedInput, changeLabel, changeLine, dryRun, parseGraphChange, parseProposal, proposalItems, summarizeChange, toggleChange } from "./graph-change.js";
import { applyBpOps, type BpDoc } from "./unreal-bp.js";

const doc: BpDoc = {
  path: "/Game/BP_Door.BP_Door",
  name: "BP_Door",
  variables: [],
  graphs: [{
    name: "EventGraph",
    kind: "event",
    nodes: [
      { id: "ev", title: "Event BeginPlay", class: "K2Node_Event", x: 0, y: 0, pins: [{ name: "then", dir: "out", type: "exec" }] },
      { id: "old", title: "Delay", class: "K2Node_CallFunction", x: 300, y: 0, pins: [{ name: "execute", dir: "in", type: "exec" }] },
    ],
  }],
};
const ops = [
  { op: "add", ref: "$p", type: "call", function: "KismetSystemLibrary:PrintString", x: 300, y: 100 },
  { op: "connect", from: { node: "ev", pin: "then" }, to: { node: "$p", pin: "execute" } },
  { op: "delete", node: "old" },
];

test("summarizeChange: nodes added, removed and changed, links made, and the card's words", () => {
  const after = applyBpOps(doc, "EventGraph", ops, { newId: (n) => `n${n}` }).doc;
  const c = summarizeChange(doc, after, "EventGraph");
  assert.equal(c.added.length, 1);
  assert.deepEqual(c.removed.map((n) => n.id), ["old"]);
  assert.deepEqual(c.changed.map((n) => n.id), ["ev"]);
  assert.equal(c.links, 1);
  assert.equal(c.nodes, 2);
  assert.equal(changeLabel(c, false), "+1 node, -1 node, +1 link, 1 changed");
  assert.match(changeLabel(c, true), /^\+נוד/);
  assert.equal(changeLabel({ added: [], removed: [], changed: [], links: 0, unlinked: 0 }, false), "no change");
});

test("the result line round-trips and bad lines are ignored", () => {
  const c = {
    path: doc.path, graph: "EventGraph", kind: "unreal" as const, nodes: 1,
    added: [{ id: "ev", title: "Event BeginPlay", class: "K2Node_Event" }],
    removed: [], changed: [], links: 0, unlinked: 0,
  };
  const line = `[graph-change] ${JSON.stringify(c)}`;
  assert.equal(changeLine(c), line);
  assert.deepEqual(parseGraphChange(`Applied 1/1.\n${line}\nDone.`), c);
  assert.equal(parseGraphChange("Applied 1/1."), undefined);
  assert.equal(parseGraphChange("[graph-change] {not json"), undefined);
  assert.equal(parseProposal("[graph-proposal] []"), undefined);
});

test("proposalItems: words per operation and which earlier change each one needs", () => {
  const items = proposalItems(doc, "EventGraph", ops);
  assert.equal(items.length, 3);
  assert.match(items[0]!.label, /^\+ /);
  assert.deepEqual(items[1]!.needs, [0]);
  assert.match(items[1]!.label, /Event BeginPlay\.then → .*\.execute/);
  assert.equal(items[2]!.label, "− Delay");
});

test("toggleChange: accepting pulls in what it needs, rejecting drops what depends on it", () => {
  const items = proposalItems(doc, "EventGraph", ops);
  const all = new Set([0, 1, 2]);
  assert.deepEqual([...toggleChange(items, all, 0, false)].sort(), [2]);
  assert.deepEqual([...toggleChange(items, new Set(), 1, true)].sort(), [0, 1]);
  assert.deepEqual([...toggleChange(items, all, 2, false)].sort(), [0, 1]);
});

test("acceptedInput: the accepted operations in order, as the write tool's input; none accepted gives nothing", () => {
  const p = { path: doc.path, graph: "EventGraph", items: proposalItems(doc, "EventGraph", ops) };
  assert.deepEqual(acceptedInput(p, new Set([2, 0])), {
    path: doc.path, graph: "EventGraph", ops: [ops[0], ops[2]], request: "Apply the 2 accepted changes.",
  });
  assert.equal(acceptedInput(p, new Set()), undefined);
});

test("summarizeChange: an empty document has no changes", () => {
  const empty = { ...doc, graphs: [] };
  assert.deepEqual(summarizeChange(empty, empty, "EventGraph"), {
    path: doc.path, graph: "EventGraph", kind: "unreal", nodes: 0,
    added: [], removed: [], changed: [], links: 0, unlinked: 0,
  });
  assert.deepEqual(proposalItems(empty, "EventGraph", []), []);
  assert.deepEqual(dryRun(empty, "EventGraph", []), []);
});

test("summarizeChange: compares a cycle and a dangling link without changing either graph", () => {
  const before = structuredClone(doc);
  const [source, target] = before.graphs[0]!.nodes;
  source!.pins[0]!.links = ["old:execute", "missing:execute"];
  target!.pins.push({ name: "then", dir: "out", type: "exec", links: ["ev:execute"] });
  source!.pins.push({ name: "execute", dir: "in", type: "exec", links: ["old:then"] });
  target!.pins[0]!.links = ["ev:then"];

  const after = structuredClone(before);
  after.graphs[0]!.nodes[0]!.pins[0]!.links = ["old:execute"];
  const snapshot = structuredClone({ before, after });
  const change = summarizeChange(before, after, "EventGraph");
  assert.deepEqual(change.changed.map((node) => node.id), ["ev"]);
  assert.equal(change.links, 0);
  assert.equal(change.unlinked, 1);
  assert.deepEqual({ before, after }, snapshot);
});

test("summarizeChange: reordering links does not rewire a node", { todo: "Outgoing link order is treated as a node change" }, () => {
  const before = structuredClone(doc);
  const nodes = before.graphs[0]!.nodes;
  const [source, target] = nodes;
  nodes.push({ ...structuredClone(target!), id: "other" });
  source!.pins[0]!.links = ["old:execute", "other:execute"];
  target!.pins[0]!.links = ["ev:then"];
  nodes[2]!.pins[0]!.links = ["ev:then"];
  const after = structuredClone(before);
  after.graphs[0]!.nodes[0]!.pins[0]!.links!.reverse();

  const change = summarizeChange(before, after, "EventGraph");
  assert.equal(change.links, 0);
  assert.equal(change.unlinked, 0);
  assert.deepEqual(change.changed, []);
});

test("parseProposal: reads a tagged proposal for an empty graph", () => {
  const proposal = { path: doc.path, graph: "EventGraph", kind: "unreal", note: "No operations", items: [] };
  assert.deepEqual(parseProposal(`Preview only.\n[graph-proposal] ${JSON.stringify(proposal)}\nDone.`), proposal);
  assert.equal(parseProposal('[graph-proposal] {"path":"Door"}'), undefined);
});

test("toggleChange: accepts and rejects both sides of a dependency cycle", () => {
  const items = [
    { op: { op: "move", node: "ev" }, label: "Move event", needs: [1] },
    { op: { op: "move", node: "old" }, label: "Move delay", needs: [0] },
  ];
  const snapshot = structuredClone(items);
  const accepted = new Set<number>();
  const all = toggleChange(items, accepted, 0, true);
  assert.deepEqual(all, new Set([0, 1]));
  assert.deepEqual(toggleChange(items, all, 1, false), new Set());
  assert.deepEqual(accepted, new Set());
  assert.deepEqual(all, new Set([0, 1]));
  assert.deepEqual(items, snapshot);
});

test("dryRun: reports a missing link target and leaves the input graph intact", () => {
  const before = structuredClone(doc);
  const snapshot = structuredClone(before);
  const missing = { op: "connect", from: { node: "ev", pin: "then" }, to: { node: "missing", pin: "execute" } };
  assert.deepEqual(dryRun(before, "EventGraph", [...ops.slice(0, 2), missing]), [true, true, false]);
  assert.deepEqual(before, snapshot);
});
