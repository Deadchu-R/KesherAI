import test from "node:test";
import assert from "node:assert/strict";
import { mcpHandle, MCP_TOOLS } from "./mcp.js";

const run = async (name: string) => ({ ok: name !== "stop", say: { en: `did ${name}`, he: "בוצע" } });

test("initialize names the server and offers tools", async () => {
  const a = await mcpHandle({ jsonrpc: "2.0", id: 1, method: "initialize" }, run, "1.2.3");
  assert.equal((a?.result as { serverInfo: { version: string } }).serverInfo.version, "1.2.3");
});

test("tools/list has open, update and repair", async () => {
  const a = await mcpHandle({ jsonrpc: "2.0", id: 2, method: "tools/list" }, run, "1");
  const names = (a?.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
  for (const n of ["kesher_open", "kesher_update", "kesher_repair"]) assert.ok(names.includes(n));
  assert.equal(names.length, MCP_TOOLS.length);
});

test("tools/call runs the command and flags a failure", async () => {
  const a = await mcpHandle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "kesher_repair" } }, run, "1");
  assert.match((a?.result as { content: Array<{ text: string }> }).content[0]!.text, /did repair/);
  const b = await mcpHandle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "kesher_stop" } }, run, "1");
  assert.equal((b?.result as { isError: boolean }).isError, true);
});

test("an unknown tool or method is an error, a notification gets no answer", async () => {
  assert.equal((await mcpHandle({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "rm" } }, run, "1"))?.error?.code, -32602);
  assert.equal((await mcpHandle({ jsonrpc: "2.0", id: 6, method: "nope" }, run, "1"))?.error?.code, -32601);
  assert.equal(await mcpHandle({ jsonrpc: "2.0", method: "notifications/initialized" }, run, "1"), undefined);
  assert.equal((await mcpHandle("garbage", run, "1"))?.error?.code, -32600);
});
