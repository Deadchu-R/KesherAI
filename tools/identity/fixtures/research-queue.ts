/** Golden fixtures of the research queue, for tests/research_queue.rs (UA5.2). Everything is made up. */
import { agentSlots, applyLeaseEvents, buildOutbox, cleanQueue, itemState, queueAct, queueOrder, QUEUE_DEFAULTS, type QueueSaved, type WaitingPrompt } from "../../../packages/core/src/research-queue.js";
import { AGENT_LIMITS, TASK_CATEGORIES } from "../../../packages/shared/src/index.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [{ fn: "constants", o: [QUEUE_DEFAULTS, AGENT_LIMITS.outboxItems] }];
let seed = 13;
const rand = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const some = <T>(a: readonly T[], max: number): T[] => Array.from({ length: rand(max + 1) }, () => one(a));

const NUMBERS = [0, 1, 2, 3, 5, 9, 30, -1, 2.5, 7.5, -0.5, 100, 1e15];
const ODD: unknown[] = [null, true, false, "", " 4 ", "0x10", "0b11", "0o7", "1e2", "Infinity", "-Infinity", "inf", "nan", "+5", "5.", ".5", "1_0", "12abc", "0x", "\u00a06\ufeff", [], [3], ["4"], [1, 2], {}, "A", "H", "a"];
const any = (): unknown => (rand(2) ? one(NUMBERS) : one(ODD));
const KEYS = ["1", "2", "10", "007", "123456789", "1234567890", "x", "0", "33", "4"];
const TITLES = ["T", "", "שלום", "t".repeat(199) + "😀", "u".repeat(230), "private stuff"];
const saved = (): unknown => {
  const o: Record<string, unknown> = {};
  if (rand(3)) o.on = one([true, true, false, "true", 1]);
  for (const k of ["agents", "leaseHours", "everyHours"]) if (rand(3)) o[k] = any();
  for (const k of ["order", "paused", "removed", "submitted"]) if (rand(2)) o[k] = rand(8) ? Array.from({ length: rand(6) }, any) : any();
  if (rand(2)) o.leases = Object.fromEntries(some(KEYS, 4).map((k) => [k, rand(8) ? { ...(rand(8) ? { agent: one(["A", "B", "CD", "", 3]) } : {}), ...(rand(2) ? { title: rand(2) ? one(TITLES) : any() } : {}), ...(rand(2) ? { at: any() } : {}), ...(rand(8) ? { until: rand(8) ? 1000 + rand(1000) : "soon" } : {}) } : any()]));
  if (rand(2)) o.log = Object.fromEntries(some(["A", "B", "H", "I", "AA", "a"], 3).map((k) => [k, rand(6) ? { ...(rand(2) ? { lastPullAt: any() } : {}), ...(rand(2) ? { lastSubmitAt: 5 + rand(5) } : {}), ...(rand(2) ? { lastTitle: rand(2) ? one(TITLES) : 4 } : {}), extra: 1 } : any()]));
  if (rand(3) === 0) o.emptyTold = one([true, false, "yes"]);
  return rand(30) ? o : any();
};
for (let n = 0; n < 600; n++) {
  const x = JSON.parse(JSON.stringify(saved() ?? null)) as unknown;
  cases.push({ fn: "clean", i: x, o: cleanQueue(x) });
}

const prompts = (): WaitingPrompt[] =>
  [...new Set(Array.from({ length: rand(14) }, () => 1 + rand(20)))].map((id) => ({ id, title: one(TITLES), prompt: rand(90) ? one(["p", "private key here", "ask about x"]) : "q".repeat(6001), ...(rand(3) ? { category: one(TASK_CATEGORIES.slice(0, 6).concat(["future", "platform"])) } : {}) }));
const leaks = (t: string) => t.includes("private");
const ACTIONS = ["up", "down", "top", "pause", "resume", "remove", "restore"] as const;
for (let walk = 0; walk < 60; walk++) {
  let q: QueueSaved = { ...cleanQueue({}), on: !!rand(5), agents: 1 + rand(8) };
  const start = q;
  let now = 1000;
  const steps: unknown[] = [];
  for (let n = 0; n < 8; n++) {
    now += rand(300);
    const waiting = prompts();
    const order = queueOrder(q, waiting);
    const current = order.map((w) => w.id);
    const id = rand(6) && current.length ? one(current) : 1 + rand(20);
    const action = one(ACTIONS);
    q = queueAct(q, current, id, action);
    const events = Array.from({ length: rand(4) }, () => {
      const event = one(["leased", "leased", "expired", "done", "done", "idle"] as const);
      const title = rand(3) ? one(TITLES) : undefined;
      return { event, agent: one(["A", "B", "C", "?"]), at: now, ...(rand(10) ? { id: rand(10) ? String(1 + rand(20)) : one(["abc", "007", "", "0", "1.5"]) } : {}), ...(title !== undefined ? { title } : {}), ...(rand(8) ? { until: rand(8) ? now + rand(1000) : 0 } : {}) };
    });
    const left = rand(3) ? 0 : 1 + rand(3);
    const applied = applyLeaseEvents(q, events, () => left);
    q = applied.queue;
    const after = queueOrder(q, waiting);
    const ending = rand(8) ? one(["end", "e".repeat(4001)]) : "private ending";
    const built = buildOutbox(q, after, ending, leaks, `r${n}`, now);
    steps.push({ waiting, id, action, events, left, ending, now, o: { order: current, queue: q, notes: applied.notes, built, slots: agentSlots(q, now), states: after.map((w) => itemState(q, w.id, built.held, now)) } });
  }
  cases.push({ fn: "walk", q: start, o: steps });
}
// A cut inside a surrogate pair drops the half here.
writeGolden("research-queue", cases.map((c) => JSON.parse(JSON.stringify(c), (_k, v) => (typeof v === "string" ? v.replace(/\p{Cs}/gu, "") : v))));
