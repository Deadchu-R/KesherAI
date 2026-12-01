import { test } from "node:test";
import assert from "node:assert/strict";
import { HEBREW_CASES, runHebrewCheck, scoreHebrew } from "./hebrew-check.js";

const c = HEBREW_CASES[2]!; // Run `npm test` before you push to GitHub.

test("scoreHebrew: a good translation with the names kept scores full", () => {
  const r = scoreHebrew(c, "הרץ npm test לפני שאתה דוחף ל-GitHub.");
  assert.deepEqual([r.score, r.issues], [100, []]);
});

test("scoreHebrew: English left, a lost name and a missing key word are each named", () => {
  assert.ok(scoreHebrew(c, "Run npm test before you push to GitHub").issues.includes("not Hebrew"));
  const lost = scoreHebrew(c, "הרץ בדיקות לפני שאתה דוחף ל-גיטהאב.");
  assert.ok(lost.issues.some((i) => i.startsWith("lost: ")) && lost.score < 80);
  const nokey = scoreHebrew(c, "אחרי הדחיפה npm test GitHub");
  assert.ok(nokey.issues.some((i) => i.startsWith("missing")));
});

test("scoreHebrew: a loop loses the last 10 points", () => {
  const loop = "הרץ npm test לפני GitHub " + "תמיד תמיד תמיד תמיד ".repeat(3);
  const r = scoreHebrew(c, loop);
  assert.ok(r.issues.includes("loop") && r.score <= 90);
});

test("runHebrewCheck: averages the answers, counts failures, passes the model name and the times", async () => {
  let n = 0;
  let t = 0;
  const rep = await runHebrewCheck("model-2b.gguf", async () => {
    n++;
    if (n === 1) throw new Error("down");
    if (n === 2) return "";
    return "קובץ תיקייה הורדה מחיקה";
  }, () => (t += 100));
  assert.equal(rep.model, "model-2b.gguf");
  assert.equal(rep.failed, 2);
  assert.equal(rep.cases.length, HEBREW_CASES.length);
  assert.equal(rep.avgMs, 100);
  assert.ok(rep.average > 0 && rep.average <= 100);
});
