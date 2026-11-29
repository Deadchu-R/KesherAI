import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentEvent, AgentMessage } from "@kesher/shared";
import { AgentSession, gateView, type ModelTurn } from "./session.js";
import { CODE_TOOLS, type AgentTool } from "./tools.js";

/** A light tool for the gate (the real web_search lives in tools; a fake is enough here). */
const search: AgentTool = { risk: "safe", spec: { name: "web_search", description: "Search the web", inputSchema: { type: "object", properties: { query: { type: "string" } } } }, run: async () => ({ output: "Haifa: 24°C, sunny" }) };

/** Sends a message and waits until the session is idle again. */
async function ask(session: AgentSession, text: string): Promise<void> {
  const idle = new Promise<void>((resolve) => {
    const on = (e: AgentEvent) => {
      if (e.type === "status" && e.status === "idle") {
        session.off("event", on);
        resolve();
      }
    };
    session.on("event", on);
  });
  session.send(text);
  await idle;
}

test("gate turn: the small model answers with only its light tools; the answer is marked by the gate; the main model is not asked", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-agent-gate-"));
  let mainAsked = 0;
  const main: ModelTurn = async () => (mainAsked++, { text: "main", toolCalls: [] });
  const offered: string[][] = [];
  let step = 0;
  const gate: ModelTurn = async (req, _s, onText) => {
    offered.push(req.tools.map((t) => t.name));
    if (step++ === 0) return { text: "", toolCalls: [{ id: "g1", name: "web_search", arguments: { query: "weather haifa" } }] };
    onText("Sunny, 24°C.");
    return { text: "Sunny, 24°C.", toolCalls: [] };
  };
  const session = new AgentSession({ id: "g", modelId: "big", model: main, mode: "auto", workspace, tools: [...CODE_TOOLS, search], systemPrompt: "sys", route: async () => ({ tools: [], gate: { modelId: "cpu/gate", model: gate, tools: ["web_search", "write_file_not_light"] } }) });
  await ask(session, "weather in Haifa?");
  assert.equal(mainAsked, 0);
  assert.deepEqual(offered, [["web_search"], ["web_search"]], "only the light tool it was given (and that exists)");
  const answer = session.events.find((e) => e.type === "assistant");
  assert.ok(answer && answer.type === "assistant" && answer.by === "gate" && answer.text === "Sunny, 24°C.");
  assert.ok(session.events.some((e) => e.type === "tool_call" && e.name === "web_search"), "its tool step shows like any other");
});

test("gate turn: a tool outside its set, or an empty answer, hands the message to the main model", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-agent-gate-"));
  let mainAsked = 0;
  const main: ModelTurn = async (_r, _s, onText) => (mainAsked++, onText("main answer"), { text: "main answer", toolCalls: [] });
  let reply: Awaited<ReturnType<ModelTurn>> = { text: "", toolCalls: [{ id: "x", name: "write_file", arguments: { path: "a", content: "b" } }] };
  const gate: ModelTurn = async () => reply;
  const session = new AgentSession({ id: "g2", modelId: "big", model: main, mode: "auto", workspace, tools: [...CODE_TOOLS, search], systemPrompt: "sys", route: async () => ({ tools: [], gate: { modelId: "cpu/gate", model: gate, tools: ["web_search"] } }) });
  await ask(session, "write a file");
  assert.equal(mainAsked, 1);
  reply = { text: "", toolCalls: [] };
  await ask(session, "something hard");
  assert.equal(mainAsked, 2);
  const answers = session.events.filter((e) => e.type === "assistant");
  assert.ok(answers.every((e) => e.type === "assistant" && !e.by));
});

test("live translation: the main model's answer comes out translated sentence by sentence; the original stays attached", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-agent-gate-"));
  const main: ModelTurn = async (_r, _s, onText) => {
    for (const d of ["Hello. ", "This is ", "fine."]) onText(d);
    return { text: "Hello. This is fine.", toolCalls: [] };
  };
  const session = new AgentSession({ id: "t", modelId: "big", model: main, mode: "auto", workspace, tools: [...CODE_TOOLS], systemPrompt: "sys", route: async () => ({ tools: [], translate: async (s) => `<${s}>` }) });
  const parts: string[] = [];
  session.on("event", (e: AgentEvent) => void (e.type === "translated_delta" && parts.push(e.text)));
  await ask(session, "שלום");
  const answer = session.events.find((e) => e.type === "assistant");
  assert.ok(answer && answer.type === "assistant");
  assert.equal(answer.text, "<Hello.> <This is fine.>");
  assert.equal(answer.original, "Hello. This is fine.");
  assert.deepEqual(parts, ["<Hello.> ", "<This is fine.>"]);
});

test("gateView keeps the system turn and the last three user messages with what followed them", () => {
  const m: AgentMessage[] = [{ role: "system", content: "s" }];
  for (let i = 0; i < 5; i++) m.push({ role: "user", content: `u${i}` }, { role: "assistant", content: `a${i}` });
  assert.deepEqual(gateView(m).map((x) => x.content), ["s", "u2", "a2", "u3", "a3", "u4", "a4"]);
});

test("answer with the big model: the re-sent message is marked bigFor (the chat shows the question once)", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-agent-gate-"));
  const main: ModelTurn = async () => ({ text: "big answer", toolCalls: [] });
  const session = new AgentSession({ id: "g3", modelId: "big", model: main, mode: "auto", workspace, tools: [...CODE_TOOLS], systemPrompt: "sys" });
  const idle = new Promise<void>((resolve) => {
    const on = (e: AgentEvent) => {
      if (e.type === "status" && e.status === "idle") {
        session.off("event", on);
        resolve();
      }
    };
    session.on("event", on);
  });
  session.send("weather?", undefined, undefined, [], undefined, 7);
  await idle;
  const users = session.events.filter((e) => e.type === "user");
  assert.deepEqual(users.map((e) => (e.type === "user" ? e.bigFor : -1)), [7]);
  await ask(session, "next");
  const last = session.events.filter((e) => e.type === "user").at(-1);
  assert.ok(last && last.type === "user" && last.bigFor === undefined, "a plain message has no mark");
});

test("gate input translation: the big model reads the English, the chat keeps the Hebrew, the English is kept on the turn", async () => {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-agent-gate-"));
  const seen: string[] = [];
  const main: ModelTurn = async (req, _s, onText) => {
    const last = req.messages.filter((m: AgentMessage) => m.role === "user").at(-1);
    seen.push(typeof last?.content === "string" ? last.content : "");
    onText("Done.");
    return { text: "Done.", toolCalls: [] };
  };
  const session = new AgentSession({ id: "g-in", modelId: "big", model: main, mode: "auto", workspace, tools: [...CODE_TOOLS], systemPrompt: "sys", route: async () => ({ tools: [], input: "Fix the bug in src/app.ts" }) });
  await ask(session, "תקן את הבאג ב-src/app.ts");
  assert.match(seen[0]!, /^(\[KesherAI\] Now: [^\n]*\n\n)?Fix the bug in src\/app\.ts/);
  assert.ok(!/תקן/.test(seen[0]!), "the model did not get the Hebrew");
  const user = session.events.find((e) => e.type === "user");
  assert.ok(user?.type === "user" && user.text === "תקן את הבאג ב-src/app.ts", "the chat shows the user's own words");
  const sent = session.events.find((e) => e.type === "gate_input");
  assert.ok(sent?.type === "gate_input" && sent.text === "Fix the bug in src/app.ts");
});
