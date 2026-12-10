import { test } from "node:test";
import assert from "node:assert/strict";
import { byCategoryOrder, filterBySensitivity, isTaskSensitivity, sensitivityCounts, sensitivityReasonText, taskSensitivity, touchesSecurity } from "./index.js";

test("taskSensitivity: clean text is clean, with no reasons", () => {
  assert.deepEqual(taskSensitivity({ title: "Add a clear button", goal: "Add a Clear all button to the list.", allowedPaths: ["apps/web/src/**"] }), { level: "clean", reasons: [] });
});

test("taskSensitivity: security words, English and Hebrew, come back as the reasons", () => {
  const en = taskSensitivity({ title: "Rotate the API keys", goal: "Change the Token handling." });
  assert.equal(en.level, "sensitive");
  assert.deepEqual(en.reasons, ["word: keys", "word: token"]);
  const he = taskSensitivity({ title: "החלפת סיסמה", goal: "טקסט" });
  assert.equal(he.level, "sensitive");
  assert.ok(he.reasons.includes("word: סיסמ") || he.reasons.some((r) => r.startsWith("word: ")));
});

test("taskSensitivity: high risk and security paths make a task sensitive", () => {
  assert.deepEqual(taskSensitivity({ title: "Tidy", goal: "Tidy", risk: "high" }).reasons, ["high-risk"]);
  assert.deepEqual(taskSensitivity({ title: "Tidy", goal: "Tidy", allowedPaths: ["packages/core/src/auth/**", ".github/workflows/x.yml"] }).reasons, ["path: packages/core/src/auth/**", "path: .github/workflows/x.yml"]);
});

test("taskSensitivity: never weaker than touchesSecurity (same answer on every sample)", () => {
  const samples = [
    { title: "Add a clear button", goal: "UI only" },
    { title: "Fix the installer", goal: "x" },
    { title: "Pairing screen", goal: "x", allowedPaths: ["apps/web/**"] },
    { title: "x", goal: "x", risk: "high" },
    { title: "x", goal: "x", allowedPaths: ["packages/core/src/relay-keys.ts"] },
    { title: "x", goal: "the readFirst note", readFirst: "CVE-2024-1234" },
    { title: "x", goal: "x", allowedPaths: [".env.local"] },
  ];
  for (const t of samples) assert.equal(taskSensitivity(t).level === "sensitive", touchesSecurity(t), JSON.stringify(t));
});

test("taskSensitivity: the reasons stay short and repeated words count once", () => {
  const r = taskSensitivity({ title: "token token Token", goal: "secret password key auth crypto sandbox relay installer" });
  assert.ok(r.reasons.length <= 6);
  assert.equal(r.reasons.filter((x) => x === "word: token").length, 1);
});

test("isTaskSensitivity: only the stored shape passes", () => {
  assert.equal(isTaskSensitivity({ level: "clean", reasons: [] }), true);
  assert.equal(isTaskSensitivity({ level: "maybe", reasons: [] }), false);
  assert.equal(isTaskSensitivity({ level: "clean" }), false);
  assert.equal(isTaskSensitivity(null), false);
});

test("the filter keeps the order it is given, counts add up, and category order is stable", () => {
  const s = { level: "sensitive", reasons: ["word: token"] };
  const c = { level: "clean", reasons: [] };
  const tasks = [{ id: "a", category: "5", sensitivity: s }, { id: "b", category: "0a", sensitivity: c }, { id: "c", category: "0a", sensitivity: s }, { id: "d", sensitivity: undefined }];
  assert.deepEqual(filterBySensitivity(tasks, "sensitive").map((t) => t.id), ["a", "c"]);
  assert.deepEqual(filterBySensitivity(tasks, "clean").map((t) => t.id), ["b", "d"]);
  assert.deepEqual(filterBySensitivity(tasks, "all").map((t) => t.id), ["a", "b", "c", "d"]);
  assert.deepEqual(sensitivityCounts(tasks), { all: 4, sensitive: 2, clean: 2 });
  assert.deepEqual(byCategoryOrder(filterBySensitivity(tasks, "sensitive")).map((t) => t.id), ["c", "a"]);
  assert.equal(sensitivityReasonText(tasks[0]!), "token");
});
