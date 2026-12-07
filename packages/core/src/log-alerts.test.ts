import assert from "node:assert/strict";
import { test } from "node:test";
import { freshErrorPatterns, LOG_ALERT_KEEP, logAlertNote } from "./log-alerts.js";
import type { LogPattern } from "./log-patterns.js";

const pat = (id: string, extra: Partial<LogPattern> = {}): LogPattern => ({ id, template: `failed <num> ${id}`, level: "error", count: 1, trend: [], rising: false, sample: "", sampleLine: 0, lines: [], ...extra });

test("first check tells nothing and remembers what is there", () => {
  const r = freshErrorPatterns([pat("a"), pat("b")], undefined);
  assert.deepEqual(r.fresh, []);
  assert.deepEqual(r.told, ["a", "b"]);
});

test("later checks tell only new, unlabelled errors, most lines first, once", () => {
  const list = [pat("a"), pat("c", { count: 2 }), pat("d", { count: 9 }), pat("k", { label: "known" }), pat("i", { label: "ignore" }), pat("w", { level: "warning" })];
  const r = freshErrorPatterns(list, ["a"]);
  assert.deepEqual(r.fresh.map((p) => p.id), ["d", "c"]);
  assert.ok(r.told.includes("k") && r.told.includes("i") && !r.told.includes("w"));
  assert.deepEqual(freshErrorPatterns(list, r.told).fresh, []);
});

test("the remembered list is bounded", () => {
  const told = Array.from({ length: LOG_ALERT_KEEP }, (_, i) => `old${i}`);
  const r = freshErrorPatterns([pat("new")], told);
  assert.equal(r.told.length, LOG_ALERT_KEEP);
  assert.equal(r.told.at(-1), "new");
});

test("the note names the top error, counts the rest and hides secrets", () => {
  const n = logAlertNote([pat("x", { template: "token sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 refused" }), pat("y")], "en");
  assert.equal(n.title, "2 new errors in KesherAI's log");
  assert.ok(!n.body.includes("abcdefghijklmnopqrstuvwxyz0123456789"));
  assert.match(n.body, /and 1 more$/);
  assert.equal(n.path, "#/logs?source=kesher-main");
  assert.equal(logAlertNote([pat("z")], "he").title, "שגיאה חדשה ביומן של KesherAI");
});
