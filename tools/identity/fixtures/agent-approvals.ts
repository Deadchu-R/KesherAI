/** Golden cases for agent/approvals.rs (K107): one scripted chat. Made-up data only. */
import { AgentSession } from "../../../packages/agent/src/session.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
async function main(): Promise<void> {
  const proto = AgentSession.prototype as any;
  const cases: unknown[] = [];
  const events: any[] = [];
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const fake = Object.assign(Object.create(proto), {
    approvals: new Map(), questions: new Map(), settledApprovals: new Map(), editChecks: new Map(), statusValue: "idle", events: [],
    push: (e: any, persist = true) => events.push({ ...e, persist }),
  });
  const request = { callId: "c1", name: "run_command", input: { command: "x" }, preview: "p", reason: "r", helper: "h" };
  const aborts = new Map<string, AbortController>();
  const steps: any[] = [
    { do: "relay", own: "a", abort: "1" }, { do: "relay", own: "a" }, { do: "approve", id: "a", decision: "allow", feedback: "" },
    { do: "approve", id: "a", decision: "deny", feedback: "" }, { do: "approve", id: "new1", decision: "deny", feedback: "no" },
    { do: "approve", id: "zzz", decision: "allow", feedback: "" }, { do: "relay", own: "b", abort: "2" }, { do: "abort", which: "2" }, { do: "approve", id: "b", decision: "always", feedback: "" },
    { do: "relay", own: "", abort: "3", stopped: true },
    { do: "handOver", answer: "continue" }, { do: "answer", id: "nope" },
    { do: "handOver", answer: "cancel" },
  ];
  let n = 0;
  const made = new Map<string, string>();
  for (const step of steps) {
    events.length = 0;
    let out: any = null;
    let id = "";
    if (step.do === "relay") {
      const abort = new AbortController();
      if (step.stopped) abort.abort();
      if (step.abort) aborts.set(step.abort, abort);
      // The fresh id is random: the port is given it.
      void fake.relayApproval({ ...request, ...(step.own ? { requestId: step.own } : {}) }, step.abort ? abort.signal : undefined);
      const sent = events.find((e) => e.type === "approval_request" || e.type === "approval_result");
      id = sent.requestId;
    } else if (step.do === "abort") aborts.get(step.which)!.abort();
    else if (step.do === "approve") out = fake.answerApproval(made.get(step.id) ?? step.id, step.decision, step.feedback || undefined);
    else if (step.do === "handOver") {
      const done = fake.handOver("Sign in", { site: "x" }, new AbortController().signal);
      id = events[0].questionId;
      out = fake.answer(id, step.answer);
      await done;
    } else out = fake.answer(step.id, "x");
    await tick();
    let told = JSON.stringify({ out, events });
    if (step.do === "relay" && id !== step.own) {
      made.set(`new${++n}`, id);
      told = told.replaceAll(id, `new${n}`);
    }
    for (const [name, real] of made) told = told.replaceAll(real, name);
    if (step.do === "handOver") told = told.replaceAll(id, "q");
    cases.push({ fn: "step", in: step, out: JSON.parse(told) });
  }
  const at = "2026-01-01T00:00:00.000Z";
  const old = [{ type: "approval_request", requestId: "1" }, { type: "question", questionId: "2" }, { type: "approval_request", requestId: "3" }, { type: "approval_result", requestId: "3" }, { type: "question", questionId: "4" }, { type: "answer", questionId: "4" }].map((e, i) => ({ ...e, seq: i + 1, at }));
  events.length = 0;
  fake.expireUnanswered.call({ events: old, push: fake.push });
  cases.push({ fn: "expire", in: old, out: [...events] });
  const msg = (role: string, content: string) => ({ role, content });
  const talk = [msg("user", "one"), msg("user", "[KesherAI] note from the app"), msg("user", "two\n\n---\nattached file"), msg("assistant", "a"), msg("user", "GUEST hi"), msg("user", "three\n\n[KesherAI] Reply in Hebrew."), msg("user", "four")];
  const asked = proto.askedLately.call({ messages: talk, untrustedUser: (c: string) => (c.startsWith("GUEST") ? c : undefined) });
  cases.push({ fn: "asked", in: talk, out: asked });
  writeGolden("agent-approvals", cases);
}
void main();
