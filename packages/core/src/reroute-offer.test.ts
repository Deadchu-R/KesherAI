import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentEvent } from "@kesher/shared";
import { RerouteMarks, isOutOfMemory, offerShown, watchFirstWord } from "./reroute-offer.js";

const ev = (e: object, seq: number) => ({ seq, at: "t", ...e }) as unknown as AgentEvent;

test("a silent model call makes one offer; a first word cancels it", async () => {
  const slow: string[] = [];
  const a = watchFirstWord((r) => slow.push(r), 10);
  await new Promise((r) => setTimeout(r, 40));
  a.stop();
  assert.deepEqual(slow, ["slow"]);
  const quick: string[] = [];
  const b = watchFirstWord((r) => quick.push(r), 20);
  b.word();
  await new Promise((r) => setTimeout(r, 50)); // flake-scan-ok: proves a cancelled timer never fires (a negative check must wait past the limit)
  assert.deepEqual(quick, []);
});

test("out-of-memory errors are recognised, others are not", () => {
  assert.ok(isOutOfMemory("CUDA error: out of memory"));
  assert.ok(isOutOfMemory("llama_model_load: failed to allocate buffer"));
  assert.ok(!isOutOfMemory("401 unauthorized"));
});

test("one offer per turn: a new user message starts again", () => {
  const evs = [ev({ type: "user", text: "a" }, 1), ev({ type: "reroute_offer", reason: "slow" }, 2)];
  assert.equal(offerShown(evs), true);
  assert.equal(offerShown([...evs, ev({ type: "user", text: "b" }, 3)]), false);
  assert.equal(offerShown([]), false);
});

test("the reroute mark is per chat and ends with clear", () => {
  const m = new RerouteMarks();
  m.mark("c1");
  assert.equal(m.has("c1"), true);
  assert.equal(m.has("c2"), false);
  m.clear("c1");
  assert.equal(m.has("c1"), false);
});
