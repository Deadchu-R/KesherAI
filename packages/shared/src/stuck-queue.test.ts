import { test } from "node:test";
import assert from "node:assert/strict";
import { detectStuckQueues, markAsked, stuckDecisions, type StuckInput } from "./stuck-queue.js";

const day = new Date(2026, 11, 19, 14, 0).getTime();
const night = new Date(2026, 11, 19, 23, 30).getTime();
const t = (id: string, over: Partial<StuckInput> = {}): StuckInput => ({ id, title: `T ${id}`, kind: "design", size: "S", risk: "low", status: "waiting", executor: "antigravity", runBy: "antigravity", relayOk: true, trainOk: true, sensitive: false, ...over });
const rooms = { antigravity: { open: false, reason: "quota out" }, ghostcli: { open: true, relay: true }, local: { open: true }, gemini: { open: true, training: true }, "gemini-code": { open: true, training: true, maxSize: "M" as const } };

test("a stuck Antigravity queue gives ONE grouped question with targets", () => {
  const r = detectStuckQueues([t("a"), t("b"), t("c")], rooms, { now: day });
  assert.ok(r.question);
  assert.equal(r.question.tasks.length, 3);
  assert.ok(r.question.tasks.every((x) => x.target === "ghostcli"));
  assert.deepEqual(r.question.buttons.map((b) => b.id), ["move-all", "choose", "wait"]);
  assert.match(r.question.text.en, /3 tasks are stuck/);
});

test("rules: sensitive never moves, Gemini code only low risk, local only at night", () => {
  assert.equal(detectStuckQueues([t("s", { sensitive: true, risk: "high" })], rooms, { now: day }).question, undefined);
  const noGhost = { ...rooms, ghostcli: { open: false }, "gemini-code": { open: false } };
  assert.equal(detectStuckQueues([t("m", { risk: "medium", relayOk: false })], noGhost, { now: day }).question, undefined);
  assert.equal(detectStuckQueues([t("l", { relayOk: false })], noGhost, { now: day }).question, undefined);
  assert.equal(detectStuckQueues([t("l", { relayOk: false })], noGhost, { now: night }).question?.tasks[0]?.target, "local");
  const geminiCode = { ...rooms, ghostcli: { open: false } };
  assert.equal(detectStuckQueues([t("m", { risk: "medium", relayOk: false })], geminiCode, { now: day }).question, undefined);
  assert.equal(detectStuckQueues([t("l")], geminiCode, { now: day }).question?.tasks[0]?.target, "gemini-code");
});

test("research goes to Gemini free", () => {
  const r = detectStuckQueues([t("r", { kind: "research" })], rooms, { now: day });
  assert.equal(r.question?.tasks[0]?.target, "gemini");
});

test("busy target is skipped; onlyThis and running tasks are not stuck", () => {
  assert.equal(detectStuckQueues([t("a")], rooms, { now: day, busy: ["ghostcli", "gemini-code"] }).question, undefined);
  assert.equal(detectStuckQueues([t("a", { onlyThis: true })], rooms, { now: day }).question, undefined);
  assert.equal(detectStuckQueues([t("a", { status: "running" })], rooms, { now: day }).question, undefined);
});

test("waiting-run (needsTap) counts as stuck", () => {
  const r = detectStuckQueues([t("a")], { ...rooms, antigravity: { open: true, needsTap: true } }, { now: day });
  assert.match(r.question?.tasks[0]?.why.en ?? "", /Run tap/);
});

test("cool-down: asked tasks are not asked again until it passes", () => {
  const first = detectStuckQueues([t("a")], rooms, { now: day });
  assert.ok(first.question);
  const asked = markAsked({}, first.question, day);
  assert.equal(detectStuckQueues([t("a")], rooms, { now: day + 3_600_000, asked }).question, undefined);
  assert.ok(detectStuckQueues([t("a")], rooms, { now: day + 7 * 3_600_000, asked }).question);
});

test("idle providers and claude's own agent are flagged", () => {
  const r = detectStuckQueues([t("a", { executor: "claude", runBy: "claude" })], rooms, { now: day });
  assert.deepEqual(r.claudeOwn, ["a"]);
  assert.ok(r.idle.some((i) => i.executor === "ghostcli" && i.eligible === 1));
});

test("decisions: move-all, choose, wait", () => {
  const q = detectStuckQueues([t("a"), t("b")], rooms, { now: day }).question;
  assert.ok(q);
  assert.deepEqual(stuckDecisions(q, "move-all", 1).map((d) => d.what), ["stuck-move", "stuck-move"]);
  assert.deepEqual(stuckDecisions(q, "choose", 1, { a: "gemini-code" }).map((d) => d.what), ["stuck-move", "stuck-wait"]);
  assert.ok(stuckDecisions(q, "wait", 1).every((d) => d.what === "stuck-wait"));
});
