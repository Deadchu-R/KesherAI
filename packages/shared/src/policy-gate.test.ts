import { test } from "node:test";
import assert from "node:assert/strict";
import { CLEAN_LABEL, joinLabels, labelFlowsTo, SessionTaint, ToolRegistry } from "./policy-gate.js";

test("join: integrity goes down, confidentiality goes up", () => {
  const j = joinLabels({ integrity: "untrusted", confidentiality: "public" }, { integrity: "trusted", confidentiality: "private" });
  assert.deepEqual(j, { integrity: "untrusted", confidentiality: "private" });
  assert.ok(labelFlowsTo(CLEAN_LABEL, j));
  assert.ok(!labelFlowsTo(j, CLEAN_LABEL));
});

test("registry: built-ins classified, unknown tools fail closed, MCP can register", () => {
  const r = new ToolRegistry();
  assert.equal(r.classify("read_file"), "READ_PRIVATE");
  assert.equal(r.classify("edit_file"), "WRITE_LOCAL");
  assert.equal(r.classify("mcp:x:send"), "EGRESS_EXTERNAL");
  r.register("mcp:x:lookup", "READ_PUBLIC");
  assert.equal(r.classify("mcp:x:lookup"), "READ_PUBLIC");
});

test("session: labels propagate across turns and gate egress", () => {
  const s = new SessionTaint();
  assert.ok(s.check("run_command").allow);
  s.record("read_file");
  assert.deepEqual(s.current(), { integrity: "trusted", confidentiality: "private" });
  assert.equal(s.check("run_command").allow, false);
  assert.ok(s.check("write_file").allow);
  const t = new SessionTaint();
  t.record("web_fetch");
  assert.equal(t.check("run_command").reason, "egress after untrusted input");
});
