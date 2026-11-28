import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentEvent } from "@kesher/shared";
import { currentGuardAdvice, guardHint, guardWhy } from "./run-guard-line";

const at = "2026-11-29T00:00:00.000Z";

test("the line belongs to the turn that runs now only", () => {
  const ev = (e: Record<string, unknown>, seq: number) => ({ ...e, seq, at }) as AgentEvent;
  const old = [ev({ type: "user", text: "a" }, 1), ev({ type: "run_guard", reason: "repeat" }, 2)];
  assert.equal(currentGuardAdvice(old), "repeat");
  assert.equal(currentGuardAdvice([...old, ev({ type: "user", text: "b" }, 3), ev({ type: "tool_call", callId: "c", name: "x", input: {} }, 4)]), undefined, "a new message starts a new turn");
  assert.equal(currentGuardAdvice([]), undefined);
});

test("why and hint are in both languages", () => {
  for (const r of ["stall", "repeat", "budget", "ceiling", "stuck", "off-task"] as const) {
    assert.match(guardWhy(r, true), /[א-ת]/);
    assert.match(guardHint(r, true), /[א-ת]/);
    assert.match(guardWhy(r, false), /^[A-Z]/);
    assert.ok(guardHint(r, false).length < 200, "a short hint");
  }
});
