import { test } from "node:test";
import assert from "node:assert/strict";
import { stringifyInSlices } from "./json-slices.js";

/** A chat shaped like a long run: many messages, each with many events, plus odd values JSON has rules for. */
function bigChat() {
  return {
    id: "c1",
    title: "שיחה \"ארוכה\"  ",
    updatedAt: new Date(0),
    skip: undefined,
    fn: () => 1,
    nested: { a: [1, undefined, () => 2, null], b: { c: { d: { e: [1, 2] } } } },
    messages: Array.from({ length: 80 }, (_, i) => ({
      id: `m${i}`,
      role: i % 2 ? "assistant" : "user",
      text: "x".repeat(i),
      gone: undefined,
      events: Array.from({ length: 40 }, (_, j) => ({ t: j, data: j % 7 ? { ok: true } : undefined })),
      boxed: new String("s"),
      map: new Map([["k", 1]]),
    })),
    holes: [1, , 3], // eslint-disable-line no-sparse-arrays
  };
}

test("stringifyInSlices gives exactly JSON.stringify's text", async () => {
  const chat = bigChat();
  assert.equal(await stringifyInSlices(chat), JSON.stringify(chat));
  for (const v of [null, 1, "a", true, [], {}, [undefined], { a: undefined }, Array.from({ length: 50 }, () => undefined)]) {
    assert.equal(await stringifyInSlices(v), JSON.stringify(v));
  }
  assert.equal(await stringifyInSlices(undefined), undefined);
});

test("stringifyInSlices gives the loop a turn once a slice runs out", async () => {
  let clock = 0;
  let yields = 0;
  const text = await stringifyInSlices(bigChat(), {
    sliceMs: 5,
    now: () => (clock += 1),
    yieldNow: async () => void yields++,
  });
  assert.equal(text, JSON.stringify(bigChat()));
  assert.ok(yields > 10, `expected many yields, got ${yields}`);
});

test("stringifyInSlices does not yield for a small value", async () => {
  let yields = 0;
  await stringifyInSlices({ a: 1, b: [1, 2] }, { now: () => 0, yieldNow: async () => void yields++ });
  assert.equal(yields, 0);
});
