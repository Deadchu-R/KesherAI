/** Golden fixtures of the next executor's choice and the handoff notes, for tests/task_handoff.rs (K105). */
import * as H from "../../../packages/shared/src/task-handoff.js";
import * as F from "../../../packages/shared/src/quota-failover.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, i: unknown, out: unknown) => cases.push({ fn, in: i, out });

// A fixed pseudo-random sequence, so the cases are the same every run.
let seed = 7;
const rand = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const one = <T>(a: readonly T[]): T => a[rand(a.length)]!;
const coin = () => rand(2) === 0;

const WHO = ["ghostcli", "opencode", "gemini-code", "antigravity", "local", "gemini", "opus", "claude", "codex"];
const room = () => ({ open: rand(4) !== 0, ...(coin() ? { until: 5000 } : {}), ...(rand(6) === 0 ? { needsTap: true } : {}), ...(rand(4) === 0 ? { relay: true } : {}), ...(rand(5) === 0 ? { training: true } : {}), ...(rand(6) === 0 ? { maxSize: one(["S", "M"]) } : {}), ...(rand(12) === 0 ? { extraCost: true } : {}), ...(coin() ? { left: rand(11) / 10 } : {}), ...(rand(10) === 0 ? { failing: true } : {}) });
const rooms = () => Object.fromEntries(WHO.filter(() => rand(5) !== 0).map((w) => [w, room()]));
const task = () => ({ kind: one(["code", "research", "design"]), size: one(["S", "M", "L"]), risk: one(["low", "low", "medium", "high"]), status: one(["waiting", "queued", "deferred-quota", "waiting", "running"]), executor: one(["auto", "auto", ...WHO]), runBy: one(WHO), relayOk: coin(), trainOk: coin(), sensitive: rand(5) === 0, onlyThis: rand(8) === 0, moves: rand(5), ...(rand(5) === 0 ? { movedFrom: { from: one(WHO), via: [one(WHO)] } } : {}) });
const settings = () => ({ enabled: rand(10) !== 0, moveManual: coin(), code: [one(WHO), one(WHO)], research: [one(WHO)] });

for (let n = 0; n < 700; n++) {
  const t = task();
  const r = rooms();
  const s = settings();
  add("pickFailover", { t, rooms: r, s }, F.pickFailover(t as never, r as never, s as never));
  const chain = Array.from({ length: rand(6) }, () => ({ by: coin() ? t.runBy : one(WHO), status: one(["partial", "failed", "done"]) }));
  add("pickHandoff", { t, rooms: r, s, chain }, H.pickHandoff(t as never, r as never, s, chain as never) ?? null);
  const to = one(F.FAILOVER_TARGETS.code.concat("gemini"));
  add("failoverBlock", { t, to, room: r[to] ?? null }, F.failoverBlock(t as never, to, r[to] as never) ?? null);
}
for (let n = 0; n < 60; n++) {
  const runs = Array.from({ length: rand(7) }, () => ({ at: one([0, 90_000_000, 100_000_000]), status: one(["failed", "failed", "failed", "done", "stopped"]), ...(rand(4) === 0 ? { why: one(["server", "user"]) } : {}) }));
  add("keepsFailing", { runs, now: 100_000_000 }, F.keepsFailing(runs, 100_000_000));
}
for (const hours of [null, 0, -1, 3, 500, 12.5]) add("staleRunHours", { hours }, F.staleRunHours(hours));

const reports = ["", "did a\ndid b\nc\nd\ne\nf", "Done: x\nLeft: y\n- z\n1\n2\n3\n4\n5", "openness\nNext steps: run it", "TO DO the rest", "a\r\n\r\n  still broken  \r\n", "x".repeat(250), "לא נשאר כלום", "not done_yet\nplain"];
const many = Array.from({ length: 14 }, (_, i) => ({ path: `src/f${i}.ts`, added: i % 5, removed: i % 3 }));
for (const summary of reports)
  for (const files of [[], many.slice(0, 1), many]) {
    const r = { by: one(["ghostcli", "claude", "opus"] as const), ...(coin() ? { model: "m-1" } : {}), status: one(["partial", "failed"] as const), files, ...(coin() ? { branch: "task/x-partial" } : {}), ...(summary ? { summary } : {}), ...(coin() ? { acceptance: "- one\ntwo\n\nthree\n4\n5\n6\n7" } : {}), ...(coin() ? { failNote: `${"w".repeat(320)}\nsecond\nthird` } : {}), watch: coin() ? ["a\nb", "", "c", "d", "e"] : [] };
    add("buildHandoffNote", { ...r, byName: F.EXECUTOR_NAMES[r.by] }, H.buildHandoffNote(r));
  }
for (const summary of reports)
  for (const drops of [1, 3]) {
    const r = { drops, ...(coin() ? { branch: "task/y-partial" } : {}), summary, ...(coin() ? { acceptance: "a\n- b" } : {}) };
    add("serverDropNote", r, H.serverDropNote(r));
  }
writeGolden("task-handoff", cases);
