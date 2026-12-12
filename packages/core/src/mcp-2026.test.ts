import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentTool, ToolContext } from "@kesher/agent";
import { deferTools, newStateKey, parseDiscover, PROTOCOL_2026, searchTools, signRequestState, speaks2026, verifyRequestState } from "./mcp-2026.js";

test("parseDiscover reads lists and maps, drops junk", () => {
  const d = parseDiscover({ supportedVersions: [PROTOCOL_2026, "2025-06-18", 7], capabilities: { tools: {}, tasks: {} }, extensions: { "io.modelcontextprotocol/ui": {} }, instructions: "hi" });
  assert.deepEqual(d, { versions: [PROTOCOL_2026, "2025-06-18"], capabilities: ["tools", "tasks"], extensions: ["io.modelcontextprotocol/ui"], instructions: "hi" });
  assert.deepEqual(parseDiscover(undefined), { versions: [], capabilities: [], extensions: [] });
});

test("speaks2026 compares dated versions", () => {
  assert.equal(speaks2026("2026-07-28"), true);
  assert.equal(speaks2026("2027-01-01"), true);
  assert.equal(speaks2026("2025-06-18"), false);
  assert.equal(speaks2026(undefined), false);
  assert.equal(speaks2026("latest"), false);
});

test("signed requestState resumes unchanged; tampered, foreign or expired ones are refused", () => {
  const key = newStateKey();
  const state = { server: "gh", method: "tools/call", params: { name: "x", arguments: { a: 1 } }, serverState: "opaque", exp: 2_000 };
  const tok = signRequestState(state, key);
  assert.deepEqual(verifyRequestState(tok, key, 1_000), state);
  assert.equal(verifyRequestState(tok, key, 3_000), undefined, "expired");
  assert.equal(verifyRequestState(tok, newStateKey(), 1_000), undefined, "other key");
  const [body, sig] = tok.split(".");
  const forged = Buffer.from(JSON.stringify({ ...state, server: "evil" })).toString("base64url");
  assert.equal(verifyRequestState(`${forged}.${sig}`, key, 1_000), undefined, "changed body");
  assert.equal(verifyRequestState(`${body}.${sig}.x`, key, 1_000), undefined);
  assert.equal(verifyRequestState("nonsense", key, 1_000), undefined);
});

const tool = (name: string, description: string, out = name): AgentTool => ({
  spec: { name, description, inputSchema: { type: "object", properties: {} } },
  risk: "read",
  run: async (input) => ({ output: `${out}:${JSON.stringify(input)}` }),
});

test("searchTools ranks name matches first", () => {
  const ts = [tool("mcp__gh__list_issues", "List issues"), tool("mcp__drive__search", "Find files about issues"), tool("mcp__x__weather", "Weather")];
  assert.deepEqual(searchTools(ts, "issues").map((t) => t.spec.name), ["mcp__gh__list_issues", "mcp__drive__search"]);
  assert.deepEqual(searchTools(ts, ""), []);
});

test("deferTools keeps few tools, defers many behind tool_search / tool_call", async () => {
  const few = [tool("a_one", "one")];
  assert.equal(deferTools(few, 5), few);
  const many = Array.from({ length: 10 }, (_, i) => tool(`srv_tool${i}`, `does thing ${i}`));
  const out = deferTools(many, 5);
  assert.deepEqual(out.map((t) => t.spec.name), ["tool_search", "tool_call"]);
  const ctx = {} as ToolContext;
  const found = await out[0]!.run({ query: "tool3" }, ctx);
  assert.match(found.output, /srv_tool3/);
  assert.equal(out[1]!.risk, "exec", "a deferred call still asks");
  assert.equal((await out[1]!.run({ name: "srv_tool3", input: { q: 1 } }, ctx)).output, 'srv_tool3:{"q":1}');
  await assert.rejects(out[1]!.run({ name: "nope" }, ctx), /tool_search/);
});
