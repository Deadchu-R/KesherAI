import assert from "node:assert/strict";
import { test } from "node:test";
import { artboardSize, canvasActions, canvasArtboards, canvasCategories, canvasRows, CANVAS_APPROVALS_ROW, canvasPicture, CANVAS_THUMB, proposalCategory, renderPlaceholder, safeCanvasProposals, canvasUndoSecondsLeft, type CanvasProposal } from "./design-canvas.js";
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

test("pictures: the small WebP while drawn small, the full PNG once larger; the render version is kept", () => {
  assert.equal(canvasPicture("desktop", 0.1, 1), "thumb");
  assert.equal(canvasPicture("desktop", 0.1, 2), "thumb"); // 256 device px in a 480 px thumbnail
  assert.equal(canvasPicture("desktop", 0.5, 2), "full");
  assert.equal(canvasPicture("phone", 0.6, 1), "thumb");
  assert.equal(canvasPicture("phone", 1, 1), "full");
  assert.equal(canvasPicture("phone", 0.5, Number.NaN), "thumb", "a bad ratio counts as 1");
  assert.equal(CANVAS_THUMB.desktop.h, 300);
  assert.equal(safeCanvasProposals([{ id: "a", v: "2026-12-07T10:00:00Z" }])[0]!.v, "2026-12-07T10:00:00Z");
  assert.equal(safeCanvasProposals([{ id: "a", renderedAt: "r1" }])[0]!.v, "r1", "a full or summary list carries renderedAt");
  assert.equal(safeCanvasProposals([{ id: "a" }])[0]!.v, undefined);
});

test("renderPlaceholder: rendering now, waiting (with or without a count), no browser, failed; none when done", () => {
  assert.equal(renderPlaceholder({ render: "done" }), undefined);
  assert.deepEqual(renderPlaceholder({ render: "waiting", ahead: 0 }), { kind: "now" });
  assert.deepEqual(renderPlaceholder({ render: "waiting", ahead: 0, game: true }), { kind: "game" });
  assert.deepEqual(renderPlaceholder({ render: "done", ahead: 0, game: true }), undefined);
  assert.deepEqual(renderPlaceholder({ render: "waiting", ahead: 4 }), { kind: "queue", ahead: 4 });
  assert.deepEqual(renderPlaceholder({ render: "waiting" }), { kind: "queue" });
  assert.deepEqual(renderPlaceholder({ render: "no-browser" }), { kind: "no-browser" });
  assert.deepEqual(renderPlaceholder({ render: "failed" }), { kind: "failed" });
  assert.equal(safeCanvasProposals([{ id: "a", render: "waiting", ahead: 3 }])[0]!.ahead, 3);
  assert.equal(safeCanvasProposals([{ id: "a", render: "waiting", ahead: 0, game: true }])[0]!.game, true);
  assert.equal(safeCanvasProposals([{ id: "a", render: "waiting", game: "yes" }])[0]!.game, undefined);
  assert.equal(safeCanvasProposals([{ id: "a", render: "waiting", ahead: -1 }])[0]!.ahead, undefined);
});

test("rows of the one board: approvals on top (from every category, newest first), then each category's other designs", () => {
  const list = [
    P("old", "Usage", "superseded", "2026-12-01", { supersededBy: "pub" }),
    P("pub", "Usage", "published", "2026-12-06"),
    P("acc", "Usage", "accepted", "2026-12-02"),
    P("w1", "Usage", "new", "2026-12-03", { updateOf: "acc" }),
    P("other", "Agents", "new", "2026-12-07"),
    P("gone", "Chat", "closed", "2026-12-08"),
  ];
  const rows = canvasRows(list);
  assert.deepEqual(rows.map((r) => [r.key, r.approvals, r.boards.map((b) => b.p.id)]), [
    [CANVAS_APPROVALS_ROW, true, ["other", "w1"]],
    ["Usage", false, ["acc", "pub"]],
  ]);
  assert.equal(rows[0]!.boards[1]!.old?.id, "acc"); // a redesign keeps its old version beside it in the approvals row
  assert.equal(rows[0]!.boards[0]!.newest, true); // Agents' newest
  assert.equal(rows[1]!.boards[1]!.newest, true); // Usage's newest arrival moved to the updated board
  // Nothing waits: the approvals row is still there (empty), so the board says so.
  assert.deepEqual(canvasRows([P("pub", "Usage", "published", "1")]).map((r) => [r.approvals, r.boards.length]), [[true, 0], [false, 1]]);
});
