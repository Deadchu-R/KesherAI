import assert from "node:assert/strict";
import { test } from "node:test";
import { COMPACT_AT, cacheClock, chatStatus, contextShare, imageForkAt, kTokens } from "./chat-status.js";

test("/status adds the tokens and takes the context from the last main call", () => {
  const s = chatStatus([
    { type: "user" },
    { type: "usage", role: "main", input: 1200, output: 300 },
    { type: "usage", role: "reviewer", input: 5000, output: 80 },
    { type: "usage", role: "main", input: 2400, output: 150 },
  ]);
  assert.deepEqual(s, { context: 2400, input: 8600, output: 530, calls: 3, cached: 0 });
  assert.equal(kTokens(950), "950");
  assert.equal(kTokens(12_345), "12.3K");
  assert.equal(kTokens(250_000), "250K");
});

test("contextShare: the ring's fill, capped at full, unknown before the first call", () => {
  assert.equal(contextShare(8192, 32768), 0.25);
  assert.equal(contextShare(40000, 32768), 1);
  assert.equal(contextShare(0, 32768), undefined);
  assert.equal(contextShare(1000, undefined), undefined);
  assert.ok(contextShare(27000, 32768)! >= COMPACT_AT, "compact is offered from 80%");
});

test("imageForkAt: the last answer of a turn whose main call carried a picture", () => {
  const ev = (type: string, seq: number, more: object = {}) => ({ type, seq, ...more });
  assert.equal(imageForkAt([ev("user", 1), ev("usage", 2, { role: "main", images: 1 }), ev("assistant", 3, { text: "A cat." })]), 3);
  assert.equal(imageForkAt([ev("user", 1), ev("usage", 2, { role: "main" }), ev("assistant", 3, { text: "Hi" })]), undefined, "no picture");
  assert.equal(imageForkAt([ev("user", 1), ev("usage", 2, { role: "main", images: 1 }), ev("assistant", 3, { text: "A cat." }), ev("user", 4)]), undefined, "a new turn is running");
  assert.equal(imageForkAt([ev("user", 1), ev("usage", 2, { role: "main", images: 1 }), ev("assistant", 3, { text: "  " })]), undefined, "an empty answer");
  assert.equal(imageForkAt([ev("user", 1), ev("usage", 2, { role: "main", images: 2 }), ev("usage", 3, { role: "reviewer" }), ev("assistant", 4, { text: "ok" })]), 4, "a teammate's call does not count");
});

test("cacheClock: green with time left, yellow in the last minute, red once gone (shown half an hour)", () => {
   const at = Date.parse("2026-12-11T10:00:00Z");
   const ev = [{ type: "usage", seq: 1, role: "main", at: new Date(at).toISOString(), cacheTtl: 300 }];
   assert.deepEqual(cacheClock(ev, at + 60_000), { leftMs: 240_000, state: "ok" });
  assert.deepEqual(cacheClock(ev, at + 250_000), { leftMs: 50_000, state: "soon" });
  assert.equal(cacheClock(ev, at + 301_000)?.state, "expired");
  assert.equal(cacheClock(ev, at + 300_000 + 31 * 60_000), undefined);
  assert.equal(cacheClock([{ type: "usage", seq: 1, role: "main", at: new Date(at).toISOString() }], at + 290_000), undefined, "no timed cache (local, Anthropic)");
  assert.equal(cacheClock([...ev, { type: "usage", seq: 2, role: "main", at: new Date(at).toISOString() }], at + 290_000), undefined, "the last call decides");
});
