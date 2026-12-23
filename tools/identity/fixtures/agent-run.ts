/** Golden cases for agent/run.rs and agent/execute.rs (K113, K114): the real AgentSession with a scripted model. */
import { AgentSession } from "../../../packages/agent/src/session.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const call = (id: string, name: string, args: Record<string, unknown> = {}) => ({ id, name, arguments: args });
const turn = (text: string, toolCalls: unknown[] = [], more: object = {}) => ({ text, toolCalls, ...more });
const scenarios: Array<{ name: string; mode: string; text: string; replies: any[]; decisions?: string[]; answers?: string[]; maxSteps?: number }> = [
  { name: "plain", mode: "ask", text: "hi", replies: [turn("hello")] },
  { name: "read", mode: "ask", text: "look", replies: [turn("reading", [call("1", "peek", { path: "a" }), call("2", "peek", { path: "b" })]), turn("done")] },
  { name: "allow", mode: "ask", text: "change it", replies: [turn("", [call("1", "poke", { path: "a" })]), turn("done")], decisions: ["allow"] },
  { name: "deny", mode: "ask", text: "change it", replies: [turn("", [call("1", "poke", { path: "a" })]), turn("ok then")], decisions: ["deny"] },
  { name: "always", mode: "ask", text: "change", replies: [turn("", [call("1", "poke", { path: "a" })]), turn("", [call("2", "poke", { path: "b" })]), turn("done")], decisions: ["always"] },
  { name: "plan", mode: "plan", text: "change", replies: [turn("", [call("1", "poke", { path: "a" }), call("2", "present_plan", { plan: "do x" })]), turn("waiting")] },
  { name: "auto", mode: "auto", text: "change", replies: [turn("", [call("1", "poke", { path: "a" }), call("2", "poke", { path: "a" }), call("3", "poke", { path: "a" })]), turn("done")] },
  { name: "unknown and failing", mode: "ask", text: "go", replies: [turn("", [call("1", "nothing")]), turn("", [call("2", "boom")]), turn("", [call("3", "boom")]), turn("", [call("4", "boom")]), turn("gave up")] },
  { name: "empty", mode: "ask", text: "go", replies: [turn(""), turn("now")] },
  { name: "empty twice", mode: "ask", text: "go", replies: [turn(""), turn("  ")] },
  { name: "cut", mode: "ask", text: "go", replies: [turn("half", [], { truncated: true }), turn("short")] },
  { name: "broken format", mode: "ask", text: "go", replies: ["!failed to parse tool call", turn("fine")] },
  { name: "broken twice", mode: "ask", text: "go", replies: ["!failed to parse tool call", "!failed to parse model output", turn("from what I have")] },
  { name: "no tools", mode: "ask", text: "go", replies: ["!this model does not support tools", turn("words only")] },
  { name: "error", mode: "ask", text: "go", replies: ["!the server is down"] },
  { name: "bad json", mode: "ask", text: "go", replies: [turn("", [call("1", "peek", { _invalidJson: "{" })]), turn("", [call("9", "peek", { path: "fixed" })]), turn("done")] },
  { name: "ask user", mode: "ask", text: "go", replies: [turn("", [call("1", "ask_user", { question: "which?", options: ["a", "b"] })]), turn("done")], answers: ["a"] },
  { name: "more tools", mode: "ask", text: "go", replies: [turn("", [call("1", "more_tools", { names: ["peek", "zz"] })]), turn("done")] },
  { name: "max steps", mode: "ask", text: "go", maxSteps: 2, replies: [turn("", [call("1", "peek", { path: "a" })]), turn("", [call("2", "peek", { path: "b" })])] },
  { name: "nudge", mode: "ask", text: "make me an exe", replies: [turn("I cannot."), turn("Still no."), turn("No."), turn("Sorry."), turn("Sorry.")] },
];

async function main(): Promise<void> {
  const cases: unknown[] = [];
  const tool = (name: string, risk: string) => ({
    spec: { name, description: name, inputSchema: { type: "object" } }, risk,
    run: async (input: any) => {
      if (name === "boom") throw new Error("it failed: no such file");
      return { output: `${name} ran on ${input.path ?? "?"}` };
    },
  });
  for (const s of scenarios) {
    const replies = [...s.replies];
    const asked: number[] = [];
    const model = async (request: any, _signal: unknown, onText: (t: string) => void) => {
      asked.push(request.messages.length);
      const next = replies.shift() ?? turn("(end)");
      if (typeof next === "string") throw new Error(next.slice(1));
      if (next.text) onText(next.text);
      return structuredClone(next);
    };
    const tools = [tool("peek", "read"), tool("poke", "write"), tool("boom", "read"), tool("build_executable", "safe")];
    const session = new AgentSession({ id: "s", modelId: "m", model, mode: s.mode as never, tools: tools as never, systemPrompt: "sys", ...(s.maxSteps ? { maxSteps: s.maxSteps } : {}) });
    const events: any[] = [];
    const ids = new Map<string, string>();
    const decisions = [...(s.decisions ?? [])];
    const answers = [...(s.answers ?? [])];
    const done = new Promise<void>((resolve) => {
      session.on("event", (e: any) => {
        events.push(e);
        if (e.type === "approval_request") setImmediate(() => session.approve(e.requestId, decisions.shift() as never));
        if (e.type === "question") setImmediate(() => session.answer(e.questionId, answers.shift()!));
        if (e.type === "status" && (e.status === "idle" || e.status === "error")) setImmediate(resolve);
      });
    });
    session.send(s.text);
    await done;
    const told = events.filter((e) => e.type !== "usage").map((e) => { // usage is not ported, and its times vary
      const { seq: _seq, at: _at, ...rest } = e;
      for (const key of ["requestId", "questionId"]) if (rest[key]) rest[key] = ids.get(rest[key]) ?? ids.set(rest[key], `id${ids.size + 1}`).get(rest[key])!;
      return rest;
    });
    const messages = (session as any).messages.map((m: any) => ({ ...m, content: m.content.replace(/\n\n\[KesherAI\] Now: [^\n]*/g, "") }));
    cases.push({ fn: "run", in: s, out: { events: told, messages, asked } });
  }
  writeGolden("agent-run", cases);
}
void main();
