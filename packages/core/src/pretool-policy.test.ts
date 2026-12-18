import { test } from "node:test";
import assert from "node:assert/strict";
import { hasCardNumber, LaneQueue, preToolUse, toolKindOf, type PreToolUseCall } from "./pretool-policy.js";

const call = (o: Partial<PreToolUseCall>): PreToolUseCall => ({ tool: "read_file", input: {}, lane: "foreground", mode: "ask", ...o });

test("PreToolUse: tool kinds", () => {
  assert.equal(toolKindOf("run_command"), "shell");
  assert.equal(toolKindOf("browser_type"), "browser");
  assert.equal(toolKindOf("edit_file"), "write");
  assert.equal(toolKindOf("make_thing", "write"), "write");
  assert.equal(toolKindOf("grep"), "read");
});

test("PreToolUse: reads pass; writes, shell and browser ask in the foreground and defer in the background", () => {
  assert.equal(preToolUse(call({})).action, "allow");
  for (const tool of ["write_file", "run_command", "browser_click"]) {
    assert.equal(preToolUse(call({ tool })).action, "ask");
    assert.equal(preToolUse(call({ tool, lane: "background" })).action, "defer");
  }
  assert.equal(preToolUse(call({ tool: "write_file", mode: "auto-edit" })).action, "allow");
  assert.equal(preToolUse(call({ tool: "run_command", mode: "auto-edit" })).action, "ask");
  assert.equal(preToolUse(call({ tool: "run_command", mode: "plan" })).action, "deny");
  assert.equal(preToolUse(call({ tool: "browser_click", always: true, lane: "background" })).action, "defer");
});

test("PreToolUse: only server-verified approvals count", () => {
  assert.equal(preToolUse(call({ tool: "run_command", approval: { source: "desktop" } })).action, "allow");
  assert.equal(preToolUse(call({ tool: "run_command", lane: "background", approval: { source: "remote", result: "ok" } })).action, "allow");
  for (const result of ["bad-signature", "expired", "replayed", "desktop-only"] as const) {
    assert.equal(preToolUse(call({ tool: "run_command", approval: { source: "remote", result } })).action, "deny");
  }
});

test("PreToolUse: password and card fields are hard-blocked, even when approved", () => {
  const pw = preToolUse(call({ tool: "browser_type", input: { text: "x" }, field: { tag: "input", attrs: { type: "password" } }, approval: { source: "desktop" }, mode: "auto" }));
  assert.equal(pw.action === "deny" && pw.hard, true);
  const card = preToolUse(call({ tool: "browser_type", input: { text: "4111 1111 1111 1111" }, mode: "auto" }));
  assert.equal(card.action === "deny" && card.hard, true);
  assert.equal(preToolUse(call({ tool: "browser_type", input: { text: "hello" }, approval: { source: "desktop" } })).action, "allow");
});

test("card numbers: Luhn-valid runs only", () => {
  assert.ok(hasCardNumber("pay 4111-1111-1111-1111 now"));
  assert.ok(!hasCardNumber("4111 1111 1111 1112"));
  assert.ok(!hasCardNumber("order 12345"));
});

test("lane queue: foreground first, background promoted", () => {
  const q = new LaneQueue<{ id: string }>();
  q.push({ id: "b1" }, "background");
  q.push({ id: "b2" }, "background");
  q.push({ id: "f1" }, "foreground");
  assert.ok(q.promote("b2"));
  assert.deepEqual(q.sizes(), { foreground: 2, background: 1 });
  assert.deepEqual([q.next()?.item.id, q.next()?.item.id, q.next()?.item.id, q.next()], ["f1", "b2", "b1", undefined]);
  q.push({ id: "x" }, "foreground");
  assert.ok(q.remove("x"));
  assert.ok(!q.remove("x"));
});
