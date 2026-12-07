import assert from "node:assert/strict";
import { test } from "node:test";
import { artboardSize, canvasActions, canvasArtboards, canvasCategories, proposalCategory, safeCanvasProposals, canvasUndoSecondsLeft, type CanvasProposal } from "./design-canvas.js";
import { nextProposalState } from "./design-tab.js";

const P = (id: string, screen: string, state: CanvasProposal["state"], receivedAt: string, more: Partial<CanvasProposal> = {}): CanvasProposal => ({ id, title: id, screen, state, receivedAt, render: "done", ...more });

test("safe reader: missing or wrong fields never throw; items without an id are dropped", () => {
  const out = safeCanvasProposals([null, 5, { id: "" }, { id: "a" }, { id: "b", title: 3, screen: "Usage", state: "weird", note: "x", updateOf: 7 }]);
  assert.deepEqual(out, [
    { id: "a", title: "a", screen: "", state: "new", receivedAt: "", render: "waiting" },
    { id: "b", title: "Usage", screen: "Usage", state: "new", receivedAt: "", render: "waiting", note: "x" },
  ]);
  assert.deepEqual(safeCanvasProposals({ items: [] }), []);
});

test("category: the first part of the screen's name or route", () => {
  assert.equal(proposalCategory("Settings › Parts"), "Settings");
  assert.equal(proposalCategory("#/design"), "design");
  assert.equal(proposalCategory("tasks/designs"), "tasks");
  assert.equal(proposalCategory("הגדרות > חלקים"), "הגדרות");
  assert.equal(proposalCategory(""), "");
});

test("categories: waiting first; closed, rejected and older versions are not drawn", () => {
  const list = [P("a", "Usage", "published", "1"), P("b", "Agents", "accepted", "2"), P("c", "Settings › x", "new", "3"), P("d", "Settings", "closed", "4"), P("e", "Usage", "superseded", "0")];
  assert.deepEqual(canvasCategories(list), [{ name: "Settings", count: 1, waiting: 1 }, { name: "Agents", count: 1, waiting: 0 }, { name: "Usage", count: 1, waiting: 0 }]);
});

test("artboards: waiting, approved, published order; one newest marker; the older version beside a redesign", () => {
  const list = [
    P("old", "Usage", "superseded", "2026-12-01", { supersededBy: "pub" }),
    P("pub", "Usage", "published", "2026-12-06"),
    P("acc", "Usage", "accepted", "2026-12-02"),
    P("w1", "Usage", "new", "2026-12-03", { updateOf: "acc" }),
    P("w2", "Usage", "changes", "2026-12-04"),
    P("other", "Agents", "new", "2026-12-07"),
  ];
  const boards = canvasArtboards(list, "Usage");
  assert.deepEqual(boards.map((b) => b.p.id), ["w2", "w1", "acc", "pub"]);
  assert.deepEqual(boards.map((b) => b.newest), [false, false, false, true]);
  assert.equal(boards[1]!.old?.id, "acc");
  assert.equal(boards[3]!.old?.id, "old");
  assert.equal(boards[0]!.old, undefined);
  assert.deepEqual(canvasArtboards(list, "Nothing"), []);
});

test("bar buttons follow the state machine; reject is a real transition", () => {
  assert.deepEqual(canvasActions("new"), ["approve", "reject"]);
  assert.deepEqual(canvasActions("changes"), ["approve", "reject"]);
  assert.deepEqual(canvasActions("accepted"), ["folder", "reject"]);
  assert.deepEqual(canvasActions("folder"), ["folder"]);
  for (const s of ["published", "closed", "rejected", "superseded"] as const) assert.deepEqual(canvasActions(s), []);
  assert.deepEqual(nextProposalState("new", "reject"), { state: "rejected" });
  assert.deepEqual(nextProposalState("accepted", "reject"), { state: "rejected" });
  assert.ok("error" in nextProposalState("published", "reject"));
  assert.ok("error" in nextProposalState("rejected", "reject"));
  assert.deepEqual(nextProposalState("rejected", "reopen"), { state: "new" });
});

test("undo countdown and artboard sizes", () => {
  assert.equal(canvasUndoSecondsLeft(8000, 0), 8);
  assert.equal(canvasUndoSecondsLeft(8000, 7001), 1);
  assert.equal(canvasUndoSecondsLeft(8000, 9000), 0);
  assert.ok(artboardSize(true).w > artboardSize(false).w * 2);
  assert.equal(artboardSize(false).h, artboardSize(true).h);
});
