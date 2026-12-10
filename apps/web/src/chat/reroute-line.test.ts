import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentEvent } from "@kesher/shared";
import { openRerouteOffer, rerouteWhy } from "./reroute-line";

const ev = (e: object, seq: number) => ({ seq, at: "t", ...e }) as unknown as AgentEvent;

test("the offer is open until an answer or a new message follows it", () => {
  const open = [ev({ type: "user", text: "a" }, 1), ev({ type: "reroute_offer", reason: "slow" }, 2)];
  assert.equal(openRerouteOffer(open), "slow");
  assert.equal(openRerouteOffer([...open, ev({ type: "assistant", turn: 1, text: "x" }, 3)]), undefined);
  assert.equal(openRerouteOffer([...open, ev({ type: "user", text: "b" }, 3)]), undefined);
  assert.equal(openRerouteOffer([]), undefined);
});

test("every reason has a sentence in both languages", () => {
  for (const r of ["slow", "oom", "off"] as const) {
    assert.ok(rerouteWhy(r, true).length > 5);
    assert.ok(rerouteWhy(r, false).length > 5);
  }
});
