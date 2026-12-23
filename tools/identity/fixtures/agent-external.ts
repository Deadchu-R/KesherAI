/** Golden cases for agent/external.rs (K115): the real session with a fake outside agent and teammate. */
import { AgentSession } from "../../../packages/agent/src/session.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
async function main(): Promise<void> {
  const cases: unknown[] = [];
  const scripts: any[] = [
    { name: "answer", steps: [["text", "Hel"], ["text", ""], ["text", "lo"]] },
    { name: "tools", steps: [["plan", "my plan"], ["tool", { id: "1", name: "read", input: { p: 1 } }], ["tool", { id: "1", name: "read", ok: true, output: "o", diff: "d" }], ["tool", { id: "2", name: "x", ok: false }]] },
    { name: "approval", decision: "allow", steps: [["text", "I will run it"], ["approve", { callId: "c", name: "run", preview: "ls", reason: "r" }]] },
    { name: "denied", decision: "deny", steps: [["approve", { callId: "c", name: "run", preview: "ls", reason: "r" }]] },
    { name: "fails", steps: [["text", "half"], ["throw", "agent died"]] },
  ];
  const clean = (events: any[]) => events.map((e) => {
    const { seq: _seq, at: _at, ...rest } = e;
    if (rest.requestId) rest.requestId = "id";
    return rest;
  });
  for (const s of scripts) {
    const session = new AgentSession({ id: "s", modelId: "m", model: async () => ({ text: "", toolCalls: [] }), mode: "ask", tools: [], systemPrompt: "" });
    const events: any[] = [];
    const answers: string[] = [];
    (session as any).external = {
      turn: async (text: string, io: any) => {
        answers.push(text);
        for (const [kind, value] of s.steps) {
          if (kind === "throw") throw new Error(value);
          if (kind === "approve") answers.push(await io.approve(value));
          else io[kind](value);
        }
      },
    };
    const done = new Promise<void>((resolve) => session.on("event", (e: any) => {
      events.push(e);
      if (e.type === "approval_request") setImmediate(() => session.approve(e.requestId, s.decision));
      if (e.type === "status" && (e.status === "idle" || e.status === "error")) setImmediate(resolve);
    }));
    session.send("do it");
    await done;
    cases.push({ fn: "external", in: s, out: { events: clean(events), answers: answers.slice(1) } });
  }
  for (const [review, reply] of [[false, "<think>a\nb</think> the plan "], [true, "**APPROVED** fine"], [true, "not approved"], [false, "<think>only</think>"], [false, "!offline"]] as Array<[boolean, string]>) {
    const events: any[] = [];
    const fake = { push: (e: any) => events.push(e), recordUsage: () => undefined };
    const model = async () => {
      if (reply.startsWith("!")) throw new Error(reply.slice(1));
      return { text: reply, toolCalls: [] };
    };
    const out = await (AgentSession.prototype as any).askTeammate.call(fake, { role: "planner", modelId: "m2", model }, "sys", "q", new AbortController().signal, review);
    cases.push({ fn: "teammate", in: [review, reply], out: { events, out: out ?? null } });
  }
  writeGolden("agent-external", cases);
}
void main();
