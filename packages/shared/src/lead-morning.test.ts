import assert from "node:assert/strict";
import test from "node:test";
import { cleanMemory, DECISION_MEMORY, morningDayKey, isDecided, leadMorningSettings, morningDue, morningProposals, remember, titleSimilarity, MORNING, type MorningTask } from "./lead-morning.js";

const DAY = 86_400_000;
const NOW = new Date(2026, 11, 5, 9, 0).getTime();
const task = (id: string, o: Partial<MorningTask> = {}): MorningTask => ({ id, title: `task ${id}`, status: "waiting", runBy: "opencode", ...o });

test("settings: off by default, a bad time falls back", () => {
  assert.deepEqual(leadMorningSettings(), { on: false, time: "07:30" });
  assert.deepEqual(leadMorningSettings({ on: true, time: "25:00" }), { on: true, time: "07:30" });
  assert.equal(leadMorningSettings({ on: true, time: "06:05" }).time, "06:05");
});

test("morningDue: after the set time, once a day, never while off", () => {
  const s = { on: true, time: "08:00" };
  assert.equal(morningDue(s, new Date(2026, 11, 5, 7, 59).getTime()), false);
  assert.equal(morningDue(s, new Date(2026, 11, 5, 8, 0).getTime()), true);
  assert.equal(morningDue(s, NOW, morningDayKey(NOW)), false);
  assert.equal(morningDue(s, NOW, morningDayKey(NOW - DAY)), true);
  assert.equal(morningDue({ ...s, on: false }, NOW), false);
});

test("a duplicate title closes the newer task, a short title never matches", () => {
  const a = task("a", { title: "Add the morning pass to the lead chat", addedAt: NOW - 3 * DAY });
  const b = task("b", { title: "Add the morning pass to lead chat", addedAt: NOW - DAY });
  const p = morningProposals([a, b], NOW);
  assert.equal(p.length, 1);
  assert.deepEqual(p[0]!.action, { type: "close", id: "b", duplicateOf: "a" });
  assert.equal(morningProposals([task("c", { title: "Fix bug" }), task("d", { title: "Fix bug" })], NOW).length, 0);
  assert.ok(titleSimilarity("אחד שניים שלושה ארבעה", "אחד שניים שלושה חמישה") >= 0.6);
});

test("a task that waited weeks is stale, a queued or standing or undated one is not", () => {
  const old = NOW - MORNING.staleMs - DAY;
  const p = morningProposals([task("s", { addedAt: old }), task("q", { addedAt: old, status: "queued" }), task("t", { addedAt: old, standing: true }), task("u")], NOW);
  assert.deepEqual(p.map((x) => x.id), ["close:s:stale"]);
});

test("priority against the category order: a high weight on a lesser category, a low one on the top", () => {
  const top = task("top", { title: "autonomy research queue", category: "0a" });
  const lesser = task("less", { category: "future", priority: "high" });
  const lowTop = task("lowtop", { category: "0a", priority: "low" });
  const p = morningProposals([top, lesser, lowTop], NOW);
  assert.deepEqual(p.map((x) => x.id).sort(), ["reorder:less:normal", "reorder:lowtop:normal"]);
  // Another executor's line is judged alone.
  assert.equal(morningProposals([lesser, task("x", { category: "future", runBy: "local" })], NOW).length, 0);
});

test("too big: size L or a very long goal; research reports are left alone", () => {
  const p = morningProposals([task("l", { size: "L" }), task("g", { goal: "x".repeat(MORNING.bigGoalChars + 1) }), task("r", { size: "L", kind: "research" }), task("m", { size: "M", goal: "x".repeat(9000) })], NOW);
  assert.deepEqual(p.map((x) => x.id), ["split:l", "split:g"]);
});

test("answered proposals are left out, at most 4 per kind and 10 in all", () => {
  const many = Array.from({ length: 20 }, (_, i) => task(`t${i}`, { size: "L" }));
  assert.equal(morningProposals(many, NOW).length, MORNING.perKind);
  assert.equal(morningProposals(many, NOW, (id) => id === "split:t0").some((x) => x.id === "split:t0"), false);
});

test("memory: replaces, expires by answer, stays bounded and keeps no text", () => {
  let m = remember([], "split:a", "reject", NOW);
  assert.equal(isDecided(m, "split:a", NOW + 60 * DAY), true);
  assert.equal(isDecided(m, "split:a", NOW + 91 * DAY), false);
  m = remember(m, "split:a", "later", NOW + 1);
  assert.equal(m.length, 1);
  assert.equal(isDecided(m, "split:a", NOW + DECISION_MEMORY.laterMs + 5), false);
  for (let i = 0; i < 300; i++) m = remember(m, `k${i}`, "approve", NOW);
  assert.equal(m.length, DECISION_MEMORY.max);
  assert.deepEqual(Object.keys(m[0]!).sort(), ["at", "decision", "key"]);
});

test("cleanMemory drops malformed and expired entries", () => {
  const raw = [{ key: "a", decision: "approve", at: NOW }, { key: 5 }, { key: "b", decision: "later", at: NOW - 5 * DAY }, null];
  assert.deepEqual(cleanMemory(raw, NOW).map((e) => e.key), ["a"]);
  assert.deepEqual(cleanMemory("x", NOW), []);
});
