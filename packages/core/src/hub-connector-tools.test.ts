import { test } from "node:test";
import assert from "node:assert/strict";
import { parseConnectorQuery } from "@kesher/shared";
import type { AgentTool } from "@kesher/agent";
import { ConnectorDesk } from "./hub-connector.js";
import { ToolExposure } from "./tool-exposure.js";
import { exposureDirectory } from "./mcp-exposure-tools.js";

const img: AgentTool = { risk: "safe", spec: { name: "generate_image", description: "Makes a picture.", inputSchema: { type: "object", properties: { prompt: { type: "string" } }, required: ["prompt"] } }, run: async (i) => ({ output: `ok ${String(i.prompt)}`, assetIds: ["a1"] }) };

function desk(on = true) {
  const x = new ToolExposure({ catalog: () => [img], switches: () => ({ pictures: true }), allowed: () => on, id: () => "xj-7" });
  const d = new ConnectorDesk({ tools: { directory: (f) => exposureDirectory(x, f), call: (n, a, o) => x.call(n, a, o), job: (id) => x.job(id), cancel: (id) => x.cancel(id) } }, () => 10_000, { home: "/home/someone", username: "someone" });
  return d;
}

test("the hub's line carries the three tool ops: list, call, job (queries are checked before they are sealed)", () => {
  assert.equal(parseConnectorQuery({ queryId: "q", op: "tool-call", tool: "Bad Name" }), null);
  assert.equal(parseConnectorQuery({ queryId: "q", op: "tool-call", tool: "generate_image", toolArgs: [1] }), null);
  assert.equal(parseConnectorQuery({ queryId: "q", op: "tool-call", tool: "generate_image", toolArgs: { p: "x".repeat(21_000) } }), null);
  assert.deepEqual(parseConnectorQuery({ queryId: "q", op: "tool-call", tool: "generate_image", toolArgs: { prompt: "x" } }), { queryId: "q", op: "tool-call", tool: "generate_image", toolArgs: { prompt: "x" } });
  assert.deepEqual(parseConnectorQuery({ queryId: "q", op: "tool-list", area: "pictures", word: "pic" }), { queryId: "q", op: "tool-list", area: "pictures", word: "pic" });
  assert.deepEqual(parseConnectorQuery({ queryId: "q", op: "tool-job", jobId: "xj-1", toolAction: "cancel" }), { queryId: "q", op: "tool-job", jobId: "xj-1", toolAction: "cancel" });
  assert.equal(parseConnectorQuery({ queryId: "q", op: "tool-job", jobId: "bad id" }), null);
});

test("the desk answers tool-list, tool-call and tool-job as JSON text; the opt-in gates them", async () => {
  const d = desk();
  const list = await d.answer({ queryId: "q", op: "tool-list", area: "pictures" }, true);
  assert.equal(list.ok, true);
  assert.deepEqual((JSON.parse(list.text!) as { tools: Array<{ name: string }> }).tools.map((t) => t.name), ["generate_image"]);
  const call = await d.answer({ queryId: "q", op: "tool-call", tool: "generate_image", toolArgs: { prompt: "cat" } }, true);
  const job = JSON.parse(call.text!) as { jobId: string; state: string; text: string };
  assert.equal(job.state, "done");
  assert.equal(job.text, "ok cat");
  const again = await d.answer({ queryId: "q", op: "tool-job", jobId: job.jobId }, true);
  assert.equal((JSON.parse(again.text!) as { state: string }).state, "done");
  const none = await d.answer({ queryId: "q", op: "tool-job", jobId: "xj-nope" }, true);
  assert.equal(none.ok, false);
  const refused = await d.answer({ queryId: "q", op: "tool-call", tool: "generate_image", toolArgs: {} }, true);
  assert.equal(refused.ok, false);
  assert.match(refused.text!, /"prompt" is required/);
  const closed = await d.answer({ queryId: "q", op: "tool-call", tool: "generate_image", toolArgs: { prompt: "x" } }, false);
  assert.equal(closed.ok, false);
  assert.match(closed.text!, /does not let the Claude connector in/);
});
