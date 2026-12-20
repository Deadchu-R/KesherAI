import assert from "node:assert/strict";
import { test } from "node:test";
import { handlePhoneMcp, type PhoneTaskHost } from "./phone-mcp.js";

function host(): PhoneTaskHost & { stopped: number } {
  let running = false;
  const h = {
    stopped: 0,
    status: () => (running ? { state: "running" as const, taskId: "t1" } : { state: "idle" as const }),
    submit: () => ((running = true), { taskId: "t1" }),
    answer: () => false,
    stop: () => (running ? ((running = false), h.stopped++, true) : false),
  };
  return h;
}
const call = (h: PhoneTaskHost, name: string, args: unknown = {}, auth: string | null = "Bearer tok") =>
  handlePhoneMcp(h, "tok", auth ?? undefined, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });

test("phone mcp: needs the token", () => {
  assert.equal(call(host(), "phone_task_status", {}, null).status, 401);
  assert.equal(call(host(), "phone_task_status", {}, "Bearer nope").status, 401);
  assert.equal(handlePhoneMcp(host(), "", "Bearer ", {}).status, 401);
});

test("phone mcp: lists four tools", () => {
  const r = handlePhoneMcp(host(), "tok", "Bearer tok", { jsonrpc: "2.0", id: 1, method: "tools/list" });
  assert.equal((r.body as { result: { tools: unknown[] } }).result.tools.length, 4);
});

test("phone mcp: submit, status, stop", () => {
  const h = host();
  call(h, "phone_task_submit", { task: "open settings" });
  const s = call(h, "phone_task_status").body as { result: { content: { text: string }[] } };
  assert.match(s.result.content[0]!.text, /running/);
  const stop = call(h, "phone_task_stop").body as { result: { isError: boolean } };
  assert.equal(stop.result.isError, false);
  assert.equal(h.stopped, 1);
});

test("phone mcp: notifications get 202", () => {
  assert.equal(handlePhoneMcp(host(), "tok", "Bearer tok", { jsonrpc: "2.0", method: "notifications/initialized" }).status, 202);
});
