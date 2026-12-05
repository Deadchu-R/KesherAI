import { test } from "node:test";
import assert from "node:assert/strict";
import { AGENT_TRAY_MAX, agentChipHtml, agentChipView, agentOverlayHtml, agentOverlayView, agentTrayMenu, elapsedText, overlayKey, type AgentOverlayFrame } from "./index.js";

const run = (id: string, startedAt: number, extra = {}) => ({ kind: "task" as const, id, title: `משימה ${id}`, executor: "Antigravity", startedAt, ...extra });

test("agentOverlayView: hidden when nothing runs, when off, or from an older PC", () => {
  assert.equal(agentOverlayView(undefined, 0).visible, false);
  assert.equal(agentOverlayView({ enabled: true, paused: false, runs: [] }, 0).visible, false);
  const off = agentOverlayView({ enabled: false, paused: false, runs: [run("a", 0)] }, 5000);
  assert.deepEqual([off.visible, off.rows.length, off.canPause], [false, 0, false]);
});

test("agentOverlayView: oldest first, at most three rows and a +N, elapsed time, display of the first", () => {
  const f: AgentOverlayFrame = { enabled: true, paused: false, runs: [run("d", 4000), run("a", 1000, { display: "2" }), run("c", 3000), run("b", 2000), run("e", 5000)] };
  const v = agentOverlayView(f, 65_000);
  assert.deepEqual(v.rows.map((r) => r.id), ["a", "b", "c"]);
  assert.equal(v.more, 2);
  assert.equal(v.rows[0]!.elapsed, "1:04");
  assert.equal(v.display, "2");
  assert.equal(v.headHe, "5 סוכנים פועלים על המחשב");
  assert.equal(agentOverlayView({ ...f, runs: [run("a", 0)] }, 1000).headEn, "An agent is working on this PC");
});

test("agentOverlayView: long titles are cut on one line; an empty title gets a Hebrew default by kind", () => {
  const v = agentOverlayView({ enabled: true, paused: false, runs: [run("a", 0, { title: `${"x".repeat(80)}\nnext` }), { kind: "computer", id: "c", title: " ", executor: "Gemini", startedAt: 1 }] }, 10);
  assert.ok(v.rows[0]!.title.length <= 38 && v.rows[0]!.title.endsWith("…") && !v.rows[0]!.title.includes("\n"));
  assert.equal(v.rows[1]!.title, "שליטה במחשב");
});

test("elapsedText and overlayKey: hours; the key ignores the clock but sees a new run", () => {
  assert.equal(elapsedText(3_725_000), "1:02:05");
  assert.equal(elapsedText(-5), "0:00");
  const f: AgentOverlayFrame = { enabled: true, paused: false, runs: [run("a", 0)] };
  assert.equal(overlayKey(agentOverlayView(f, 1000)), overlayKey(agentOverlayView(f, 90_000)));
  assert.notEqual(overlayKey(agentOverlayView(f, 1000)), overlayKey(agentOverlayView({ ...f, runs: [...f.runs, run("b", 1)] }, 1000)));
  assert.equal(overlayKey(agentOverlayView(undefined, 0)), "");
});

test("agentOverlayHtml: every text is escaped and the buttons are the overlay's own links", () => {
  const v = agentOverlayView({ enabled: true, paused: false, runs: [run("a<b", 0, { title: '<img src=x onerror="1">', executor: "A&B" })] }, 1000);
  const html = agentOverlayHtml(v);
  assert.ok(!html.includes("<img") && html.includes("&lt;img") && html.includes("A&amp;B"));
  assert.ok(html.includes("kesher-ao://stop/task/a%3Cb") && html.includes("kesher-ao://pause"));
  assert.ok(html.includes("default-src 'none'"));
});

test("agentChipView: green while fine, amber when something waits for Roee, red only on a failure", () => {
  const view = (extra: Partial<AgentOverlayFrame> = {}, n = 65_000) => agentOverlayView({ enabled: true, paused: false, runs: [run("a", 0)], ...extra }, n);
  const ok = agentChipView(view());
  assert.equal(ok.tone, "ok");
  assert.equal(ok.count, 1);
  assert.ok(ok.he.includes("סוכן אחד פועל") && ok.en.includes("1 agent running"));
  const wait = agentChipView(view({ waiting: 2 }));
  assert.equal(wait.tone, "wait");
  assert.ok(wait.he.includes("מחכים לך") && wait.en.includes("waiting for you"));
  const fail = agentChipView(view({ failed: 1 }));
  assert.equal(fail.tone, "fail");
  assert.ok(fail.he.includes("נפל") && fail.en.includes("failed"));
  // a failure outranks a wait, and neither appears while everything is fine
  assert.equal(agentChipView(view({ failed: 1, waiting: 3 })).tone, "fail");
  assert.equal(agentChipView(view({ waiting: 0, failed: 0 })).tone, "ok");
  // nothing runs or the overlay is off: no count to show
  assert.equal(agentChipView(agentOverlayView({ enabled: true, paused: false, runs: [] }, 0)).count, 0);
  assert.equal(agentChipView(agentOverlayView({ enabled: false, paused: false, runs: [run("a", 0)] }, 0)).count, 0);
});

test("agentChipHtml: the count on the tone's calm color, restore link, escaped", () => {
  const html = agentChipHtml(agentChipView(agentOverlayView({ enabled: true, paused: false, waiting: 1, runs: [run("a<b", 0)] }, 1000)));
  assert.ok(html.includes("background:#a86a00") && html.includes(">1<"));
  assert.ok(html.includes("kesher-ao://restore") && html.includes('aria-label="סוכן אחד פועל · מחכים לך"'));
  assert.ok(!html.includes("<img") && html.includes("default-src 'none'"));
  assert.ok(agentChipHtml(agentChipView(agentOverlayView({ enabled: true, paused: false, runs: [run("a", 0)] }, 1000))).includes("background:#2e7d32"));
  assert.ok(agentChipHtml(agentChipView(agentOverlayView({ enabled: true, paused: false, failed: 1, runs: [run("a", 0)] }, 1000))).includes("background:#b3261e"));
});

test("agentTrayMenu: Running now per agent, Pause/Resume, Show/Hide, and when the section is there", () => {
  const frame = (extra: Partial<AgentOverlayFrame> = {}) => ({ enabled: true, paused: false, runs: [run("a", 0), run("b", 30_000)], ...extra });
  const m = agentTrayMenu(frame(), 65_000);
  assert.equal(m.visible, true);
  assert.equal(m.runs.length, 2);
  assert.equal(m.runs[0]!.kind, "task");
  assert.equal(m.runs[0]!.id, "a");
  // short Hebrew title · executor · elapsed — what the tray item shows
  assert.equal(m.runs[0]!.label, "משימה a · Antigravity · 1:05");
  assert.equal(m.paused, false);
  assert.equal(m.showHide, "hide"); // the window is on screen: the menu offers Hide
  const paused = agentTrayMenu({ enabled: true, paused: true, runs: [] }, 0);
  assert.equal(paused.visible, true);
  assert.equal(paused.paused, true); // Resume, not Pause
  assert.equal(agentTrayMenu({ enabled: true, paused: false, runs: [] }, 0).visible, false);
  assert.equal(agentTrayMenu({ enabled: false, paused: true, runs: [run("a", 0)] }, 0).visible, false);
  const chip = agentTrayMenu({ enabled: true, paused: false, mode: "chip", runs: [run("a", 0)] }, 0);
  assert.equal(chip.showHide, "show"); // the window is not on screen: the menu offers Show
  const many = agentTrayMenu({ enabled: true, paused: false, runs: Array.from({ length: 8 }, (_, i) => run(`t${i}`, 0)) }, 1000);
  assert.equal(many.runs.length, AGENT_TRAY_MAX);
  assert.equal(many.more, 2);
});
