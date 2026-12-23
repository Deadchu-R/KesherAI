/** Golden lines for kesherd's task interfaces (tasks/api.rs), from the TypeScript they port. Made-up data only. */
import { freedSlotNote, queueStep, standingPlan, type FreedInput, type QueueInput, type StandingInput } from "../../../packages/core/src/inbox-queue.js";
import type { PolicyContext, PolicyVerdict, ScanFinding } from "../../../packages/core/src/inbox-policy.js";
import { classifyProcs, type LlamaProc } from "../../../packages/core/src/llama-procs.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (type: string, ...values: unknown[]) => values.forEach((v) => cases.push({ type, v }));
const call = <I>(fn: string, f: (i: I) => unknown, ...inputs: I[]) => inputs.forEach((i) => cases.push({ fn, in: i, out: f(i) }));

call<QueueInput>("queueStep", queueStep,
  { queued: 0, slotFree: true, ask: false, afterEnd: false },
  { queued: 2, slotFree: false, ask: false, afterEnd: false },
  { queued: 1, slotFree: true, heavy: "image", ask: true, afterEnd: true },
  { queued: 1, slotFree: true, ask: true, afterEnd: true },
  { queued: 1, slotFree: true, ask: true, afterEnd: false },
);
const long = "משימה ארוכה מאוד ".repeat(8);
call<FreedInput>("freedSlotNote", freedSlotNote,
  { ended: { title: "Tidy the docs", ok: true }, started: "Add a test" },
  { ended: { title: long, ok: false }, asked: "Add a test" },
  { ended: { title: "Tidy", ok: true }, waiting: long },
  { ended: { title: "Tidy", ok: false } },
);
call<StandingInput>("standingPlan", standingPlan,
  { busy: true, copies: [{ ended: false }], hasTemplate: true, now: 100 },
  { busy: true, copies: [], hasTemplate: true, now: 100 },
  { busy: false, copies: [], hasTemplate: false, now: 100 },
  { busy: false, copies: [{ ended: true, endedAt: 50 }], hasTemplate: true, now: 100 },
  { busy: false, copies: [{ ended: true, endedAt: 0 }], hasTemplate: true, now: 200_000_000 },
);
const verdict: PolicyVerdict = { verdict: "ask", rule: "Not in the allowed commands.", what: "make\tall" };
const context: PolicyContext = { worktree: "/w/t1", allowedPaths: ["src/**"], forbiddenPaths: [], commands: ["pnpm test"], research: true };
const finding: ScanFinding = { file: "a.env", kind: "API key" };
add("PolicyVerdict", verdict);
add("PolicyContext", context, { ...context, research: undefined });
add("ScanFinding", finding);
const procs: LlamaProc[] = [
  { pid: 10, ppid: 1, rssMb: 900, privateMb: 950, cmd: '/e/llama-server --model "/m/a b.gguf"' },
  { pid: 11, ppid: 5, rssMb: 100 },
];
add("LlamaProc", ...procs);
add("ProcView", ...classifyProcs(procs, { selfPid: 1, poolPids: new Map(), alive: () => false }));
writeGolden("tasks", cases);
