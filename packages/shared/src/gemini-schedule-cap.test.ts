import { test } from "node:test";
import assert from "node:assert/strict";
import { checkScheduleCap, geminiPlanOf, staggerHours } from "./gemini-schedule-cap.js";

test("plan defaults to free; the cap is 10 free and 50 Pro", () => {
  assert.equal(geminiPlanOf(undefined), "free");
  assert.equal(geminiPlanOf(" Pro "), "pro");
  assert.deepEqual(checkScheduleCap(9, "free"), { ok: true });
  assert.equal(checkScheduleCap(10, "free").ok, false);
  assert.deepEqual(checkScheduleCap(49, "pro"), { ok: true });
  assert.equal(checkScheduleCap(50, "pro").ok, false);
});

test("refusal says the cap in English and Hebrew", () => {
  const en = checkScheduleCap(10, "free");
  const he = checkScheduleCap(50, "pro", true);
  assert.ok(!en.ok && /10 active/.test(en.message));
  assert.ok(!he.ok && /50/.test(he.message) && /[א-ת]/.test(he.message));
});

test("staggerHours: spread evenly, and never more than perWindow in one 5-hour window", () => {
  assert.deepEqual(staggerHours(4, 1), [0, 6, 12, 18]);
  const hs = staggerHours(8, 2);
  assert.equal(hs.length, 8);
  for (const h of hs) assert.ok(hs.filter((o) => ((o - h + 24) % 24) < 5).length <= 2);
  assert.equal(staggerHours(10, 1).length, 4);
  assert.deepEqual(staggerHours(0), []);
});
