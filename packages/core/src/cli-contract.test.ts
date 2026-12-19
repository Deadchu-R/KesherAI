import { test } from "node:test";
import assert from "node:assert/strict";
import { CLI_SCHEMA, CliError, codeForStatus, codeOf, errorResult, EXIT, exitFor, okResult } from "./cli-contract.js";

test("exit codes are fixed and distinct (agents branch on them)", () => {
  assert.deepEqual(EXIT, { ok: 0, error: 1, usage: 2, unreachable: 3, notFound: 4, auth: 5, failed: 6, approvalDenied: 7 });
  assert.equal(new Set(Object.values(EXIT)).size, Object.keys(EXIT).length);
});

test("HTTP statuses map to error kinds", () => {
  assert.equal(codeForStatus(401), "auth");
  assert.equal(codeForStatus(403), "auth");
  assert.equal(codeForStatus(404), "notFound");
  assert.equal(codeForStatus(400), "usage");
  assert.equal(codeForStatus(500), "error");
});

test("a CliError keeps its kind; anything else is a plain error", () => {
  assert.equal(codeOf(new CliError("unreachable", "x")), "unreachable");
  assert.equal(exitFor(codeOf(new CliError("unreachable", "x"))), 3);
  assert.equal(codeOf(new Error("x")), "error");
  assert.equal(codeOf("boom"), "error");
});

test("ok and error results carry the schema, the command and a snake_case code with its exit", () => {
  assert.deepEqual(okResult("models", [1]), { schema: CLI_SCHEMA, ok: true, command: "models", data: [1] });
  const r = errorResult("run", new CliError("approvalDenied", "Not approved"), { runId: "r1" });
  assert.deepEqual(r, { schema: CLI_SCHEMA, ok: false, command: "run", error: { code: "approval_denied", message: "Not approved", exit: 7 }, data: { runId: "r1" } });
  const plain = errorResult("", "boom");
  assert.equal(plain.ok, false);
  assert.ok(!("data" in plain));
  if (!plain.ok) assert.deepEqual(plain.error, { code: "error", message: "boom", exit: 1 });
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(r)));
});
