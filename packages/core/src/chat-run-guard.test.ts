import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentSession, CODE_TOOLS, type ModelTurn } from "@kesher/agent";
import { chatGuardOn, watchChatTurns } from "./chat-run-guard.js";
import { waitFor } from "./test-util.js";

/**
 * A chat whose model reads the same file again and again (8 times), then answers. Returns its events, what the model
 * was sent on every request, and how the turn ended.
 */
async function loopingChat(guard: { on: boolean } | undefined) {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-chatguard-"));
  await writeFile(join(workspace, "a.txt"), "hello");
  let n = 0;
  const seen: string[] = [];
  const model: ModelTurn = async (req) => {
    seen.push(JSON.stringify(req.messages.map((m) => [m.role, m.content])));
    n++;
    return n <= 8 ? { text: "", toolCalls: [{ id: `c${n}`, name: "read_file", arguments: { path: "a.txt" } }] } : { text: "Done.", toolCalls: [] };
  };
  const session = new AgentSession({ id: "s", modelId: "m", model, mode: "auto", workspace, tools: CODE_TOOLS, systemPrompt: "sys" });
  const stop = guard ? watchChatTurns(session, { on: () => guard.on, limits: () => ({ stallMinutes: 10, maxRequests: 80 }), everyMs: 5 }) : () => undefined;
  session.send("read a.txt");
  await new Promise<void>((resolve) => {
    const on = (e: { type: string; status?: string }) => {
      if (e.type === "status" && (e.status === "idle" || e.status === "error")) {
        session.off("event", on);
        resolve();
      }
    };
    session.on("event", on);
    setTimeout(resolve, 5000);
  });
  stop();
  return { events: session.events, seen, answers: session.events.filter((e) => e.type === "assistant").map((e) => (e as { text: string }).text) };
}

test("chat guard: a looping model gets one advice; the turn is not stopped and the model's messages are unchanged", async () => {
  const off = await loopingChat(undefined);
  const on = await loopingChat({ on: true });
  const advice = on.events.filter((e) => e.type === "run_guard");
  assert.equal(advice.length, 1, "once per turn");
  assert.equal((advice[0] as { reason: string }).reason, "repeat");
  assert.deepEqual(on.answers, ["Done."], "the turn ran to its own end");
  assert.ok(!on.events.some((e) => e.type === "note" && /Stopped/.test((e as { text: string }).text)), "never stopped");
  assert.deepEqual(on.seen, off.seen, "the model saw exactly what it sees without the guard");
});

test("chat guard: off (the setting, a persona or a group chat) means no advice", async () => {
  const r = await loopingChat({ on: false });
  assert.equal(r.events.filter((e) => e.type === "run_guard").length, 0);
  assert.equal(chatGuardOn({}), true);
  assert.equal(chatGuardOn({ setting: false }), false, "setting off");
  assert.equal(chatGuardOn({ personaId: "coach" }), false, "persona chat");
  assert.equal(chatGuardOn({ group: ["a", "b"] }), false, "group chat");
  assert.equal(chatGuardOn({ unattended: true }), false, "self-work and the inbox have their own guard");
});

test("chat guard: tool results and compactions of a search loop are not progress; an autonomous turn stops", async () => {
  const { EventEmitter } = await import("node:events");
  let t = 1_000_000;
  const chat = Object.assign(new EventEmitter(), { notes: [] as string[], stopped: 0, runGuardAdvice: () => undefined, note(x: string) { this.notes.push(x); }, stop() { this.stopped++; } });
  const stuck: number[] = [];
  const off = watchChatTurns(chat, { on: () => false, limits: () => ({ maxMinutes: 600 }), now: () => t, everyMs: 5, autoStop: () => 15, onStuck: (m) => stuck.push(m) });
  const emit = (e: object) => chat.emit("event", e);
  emit({ type: "status", status: "running" });
  emit({ type: "user", text: "embed Readability" });
  for (let i = 0; i < 20; i++) {
    t += 60_000;
    emit({ type: "tool_call", callId: `c${i}`, name: "search", input: { pattern: i % 2 ? "docx_save_guard" : "test_docx_save_guard" } });
    emit({ type: "tool_result", callId: `c${i}`, name: "search", ok: true, output: "" });
    if (i % 3 === 0) emit({ type: "compacted", upTo: i, summary: "…" });
    await new Promise((r) => setTimeout(r, 12));
  }
  off();
  assert.equal(chat.stopped, 1, "stopped once");
  assert.deepEqual(stuck, [15]);
  assert.ok(chat.notes.some((n) => n.startsWith("Stopped: no progress")));
});

test("chat guard: with stop-what-is-stuck on, a repeat, the budget or the ceiling only advises; no progress still stops", async () => {
  const { EventEmitter } = await import("node:events");
  const cases = [
    { reason: "repeat", limits: {}, steps: 4, wait: 0 },
    { reason: "budget", limits: { maxRequests: 3 }, steps: 3, wait: 0 },
    { reason: "ceiling", limits: {}, steps: 0, wait: 121 },
  ];
  for (const c of cases) {
    let t = 1_000_000;
    const advice: string[] = [];
    const chat = Object.assign(new EventEmitter(), { stopped: 0, runGuardAdvice: (r: string) => void advice.push(r), stop() { this.stopped++; } });
    const off = watchChatTurns(chat, { on: () => true, limits: () => c.limits, now: () => t, everyMs: 5, autoStop: () => 15 });
    chat.emit("event", { type: "status", status: "running" });
    for (let i = 0; i < c.steps; i++) chat.emit("event", { type: "tool_call", callId: `c${i}`, name: "read_file", input: { path: "a" } });
    t += c.wait * 60_000;
    await waitFor(() => advice.length === 1);
    assert.equal(chat.stopped, 0, `${c.reason} does not stop`);
    t += 16 * 60_000;
    await waitFor(() => chat.stopped === 1);
    off();
    assert.deepEqual(advice, [c.reason], "advised once");
  }
});
