import { test } from "node:test";
import assert from "node:assert/strict";
import { limitDetail, LIMIT_KIND } from "./limit-fallback-view.js";

test("limitDetail names the kind and the reset, and marks a guess", () => {
  const clock = (ms: number) => `t${ms}`;
  assert.deepEqual(limitDetail({ kind: "quota", until: 5, estimated: false }, clock), { he: "המכסה נגמרה · לא לפני t5", en: "quota used up · not before t5" });
  assert.equal(limitDetail({ kind: "rate", until: 9, estimated: true }, clock).en, "rate limit · not before t9 (estimated)");
  assert.equal(limitDetail({ kind: "session", until: 9, estimated: true }, clock).he, "מגבלת סשן · לא לפני t9 (הערכה)");
});

test("every kind of limit has both languages", () => {
  for (const k of Object.values(LIMIT_KIND)) assert.ok(k.he && k.en);
});
