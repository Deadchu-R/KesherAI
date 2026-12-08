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

// ---- Design canvas v2 (Roee, 8.12): real categories, every designed screen, filters ----
import { designCategoryName, designCategoryOf, DESIGN_CATEGORIES, DESIGN_OTHER } from "./design-categories.js";
import { canvasRowOptions, CANVAS_FILTER_ALL, isCanvasFilterOff, matchesCanvasFilter, safeCanvasFilter, type CanvasFilter } from "./canvas-filter.js";
import { designBoardsToProposals } from "./design-canvas.js";

test("categories: a screen, a route or a group name maps to a real category, never to a file name", () => {
  const cases: Array<[string, string, string]> = [
    ["a11y.css", "", "settings"],
    ["agent-overlay.css", "", "autonomy"],
    ["Settings › Appearance", "", "settings"],
    ["#/c/c301", "", "chat"],
    ["צ'אט · Chat", "", "chat"],
    ["Game engines · Chat", "", "engines"],
    ["עורכים · Editors", "", "editors"],
    ["מודלים · Models", "", "models"],
    ["הורדות · Downloads", "", "models"],
    ["המחשב · Computer", "", "devices"],
    ["דפדפן ומחשב · Browser & computer", "", "tools"],
    ["סוכנים · Agents", "", "autonomy"],
    ["", "Unreal blueprint panel", "engines"], // the title is read only when the screen says nothing
    ["xyz", "nothing here", DESIGN_OTHER],
  ];
  for (const [primary, title, want] of cases) assert.equal(designCategoryOf(primary, title), want, `${primary} | ${title}`);
  assert.equal(designCategoryOf("Settings", "Chat title"), "settings"); // the screen wins over the title
  assert.ok(DESIGN_CATEGORIES.every((c) => c.he && c.en));
  assert.equal(designCategoryName("chat", true), "צ'אט");
  assert.equal(designCategoryName("models", false), "Models");
  assert.equal(designCategoryName("unknown-id", false), "unknown-id");
});

test("rows: real categories in a fixed order, the approvals row first, every design in one row", () => {
  const list = [
    P("a", "a11y.css", "published", "2026-12-01"),
    P("b", "#/c/c1", "accepted", "2026-12-05"),
    P("c", "Settings › x", "new", "2026-12-06"),
    P("d", "agent-overlay.css", "published", "2026-12-02"),
  ];
  const rows = canvasRows(list, canvasRowOptions(CANVAS_FILTER_ALL, Date.parse("2026-12-08")));
  assert.deepEqual(rows.map((r) => [r.key, r.boards.map((x) => x.p.id)]), [
    [CANVAS_APPROVALS_ROW, ["c"]],
    ["settings", ["a"]],
    ["autonomy", ["d"]],
    ["chat", ["b"]],
  ]);
});

const NOW = Date.parse("2026-12-08T12:00:00Z");
const F = (patch: Partial<CanvasFilter>): CanvasFilter => ({ ...CANVAS_FILTER_ALL, ...patch });
const rowIds = (list: CanvasProposal[], f: CanvasFilter) => canvasRows(list, canvasRowOptions(f, NOW)).flatMap((r) => r.boards.map((b) => b.p.id)).sort();
const SET = [
  P("old-pub", "Chat", "published", "2026-11-01T10:00:00Z"),
  P("new-acc", "Chat", "accepted", "2026-12-06T10:00:00Z"),
  P("new-pub", "Tools", "published", "2026-12-07T10:00:00Z"),
  P("wait", "Tools", "new", "2026-12-07T11:00:00Z"),
  P("rej", "Models", "rejected", "2026-12-04T10:00:00Z"),
  P("closed", "Models", "closed", "2026-12-04T10:00:00Z"),
];

test("filters: everything hides nothing (a rejected or closed one stays out as before)", () => {
  assert.ok(isCanvasFilterOff(CANVAS_FILTER_ALL));
  assert.deepEqual(rowIds(SET, CANVAS_FILTER_ALL), ["new-acc", "new-pub", "old-pub", "wait"]);
});

test("filters: recently approved = approved or published in the last days, not waiting ones", () => {
  assert.deepEqual(rowIds(SET, F({ status: "recent" })), ["new-acc", "new-pub"]);
});

test("filters: not yet approved = waiting and rejected (rejected ones are drawn only here)", () => {
  assert.deepEqual(rowIds(SET, F({ status: "notYet" })), ["rej", "wait"]);
});

test("filters: a date range is by calendar day, inclusive at both ends; open ends are allowed", () => {
  assert.deepEqual(rowIds(SET, F({ from: "2026-12-06", to: "2026-12-07" })), ["new-acc", "new-pub", "wait"]);
  assert.deepEqual(rowIds(SET, F({ to: "2026-11-30" })), ["old-pub"]);
  assert.deepEqual(rowIds(SET, F({ from: "2026-12-07" })), ["new-pub", "wait"]);
  assert.deepEqual(rowIds([P("nodate", "Chat", "published", "")], F({ from: "2026-01-01" })), []);
});

test("filters: one category, combined with the others; rows with nothing left are empty", () => {
  assert.deepEqual(rowIds(SET, F({ category: "chat" })), ["new-acc", "old-pub"]);
  assert.deepEqual(rowIds(SET, F({ category: "chat", status: "recent" })), ["new-acc"]);
  const rows = canvasRows(SET, canvasRowOptions(F({ category: "chat" }), NOW));
  assert.deepEqual(rows.filter((r) => r.boards.length).map((r) => r.key), ["chat"]); // the empty approvals row is dropped by the app
  assert.equal(matchesCanvasFilter(SET[0]!, F({ category: "models" }), NOW), false);
});

test("filters: an older version stays beside its kept design even when the filter would hide it", () => {
  const list = [P("v1", "Chat", "superseded", "2026-11-01T10:00:00Z", { supersededBy: "v2" }), P("v2", "Chat", "published", "2026-12-07T10:00:00Z")];
  const rows = canvasRows(list, canvasRowOptions(F({ status: "recent" }), NOW));
  assert.equal(rows.find((r) => r.key === "chat")!.boards[0]!.old?.id, "v1");
});

test("filters: a stored filter is made safe", () => {
  assert.deepEqual(safeCanvasFilter(null), CANVAS_FILTER_ALL);
  assert.deepEqual(safeCanvasFilter({ status: "bad", from: "yesterday", to: "2026-02-30x", category: 5 }), CANVAS_FILTER_ALL);
  assert.deepEqual(safeCanvasFilter({ status: "recent", from: "2026-12-01", to: "2026-12-08", category: "chat" }), { status: "recent", from: "2026-12-01", to: "2026-12-08", category: "chat" });
});

test("earlier Claude designs: the desktop and phone boards of a scenario become one design with both pictures", () => {
  const out = designBoardsToProposals([
    { name: "AgentBarOpen.dc.html", title: "Agents bar", group: "סוכנים · Agents", viewport: "desktop", hash: "a".repeat(64), changedAt: "2026-12-07T10:00:00Z" },
    { name: "AgentBarOpenPhone.dc.html", title: "Agents bar phone", group: "סוכנים · Agents", viewport: "phone", hash: "b".repeat(64), changedAt: "2026-12-07T11:00:00Z" },
    { name: "../evil", title: "x", group: "", viewport: "desktop", hash: "", changedAt: "" },
    null,
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0]!.id, "board:AgentBarOpen");
  assert.equal(out[0]!.title, "Agents bar");
  assert.equal(out[0]!.state, "published");
  assert.equal(out[0]!.receivedAt, "2026-12-07T11:00:00Z");
  assert.deepEqual(out[0]!.pics, { desktop: `/api/design/shot/AgentBarOpen.dc.html?v=${"a".repeat(12)}`, phone: `/api/design/shot/AgentBarOpenPhone.dc.html?v=${"b".repeat(12)}` });
  assert.equal(canvasRows(out, { categoryOf: (p) => designCategoryOf(p.screen, p.title) })[1]!.key, "autonomy");
  assert.deepEqual(designBoardsToProposals("nope"), []);
});
