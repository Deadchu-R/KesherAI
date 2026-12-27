/**
 * Golden fixtures of the time estimates and the changed-only task list (K11): what packages/core's task-eta.ts and
 * inbox-delta.ts answer, for apps/kesherd/crates/kesher-core/tests/task_eta.rs to replay. Made-up data only.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { etaAccuracy, etaOf, loadEtaMemory, resetEtaMemory, type EtaInput } from "../../../packages/core/src/task-eta.js";
import { InboxDeltas } from "../../../packages/core/src/inbox-delta.js";
import { writeGolden } from "../golden.mjs";

let seed = 7;
const rand = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
const pick = <T>(list: readonly T[]): T => list[rand(list.length)]!;
/** Leaves a key out half of the time. */
const maybe = (key: string, value: unknown) => (rand(2) ? { [key]: value } : {});

const NOW = 1_800_000_000_000;
const STEPS = 10;
const cases: unknown[] = [];
const dir = mkdtempSync(join(tmpdir(), "k11-"));
for (let run = 0; run < 60; run++) {
  resetEtaMemory();
  const file = join(dir, `${run}.json`);
  loadEtaMemory(file);
  const tasks: EtaInput[] = Array.from({ length: 2 + rand(14) }, (_, i) => ({
    id: `t${i}`,
    t: {
      status: pick(["queued", "running", "waiting", "held", "failed"]),
      runBy: pick(["ghostcli", "codex", "claude"]),
      ...maybe("modelUsed", pick(["m1", "m2", ""])),
      ...maybe("model", pick(["m1", "m3"])),
      ...maybe("category", pick(["a", "b"])),
      ...maybe("size", pick(["S", "M", "L"])),
    } as EtaInput["t"],
    kind: pick(["code", "design", "task"]),
    ...maybe("queuePos", rand(5)),
    ...maybe("estSteps", rand(40)),
  }));
  const steps: unknown[] = [];
  for (let step = 0; step < STEPS; step++) {
    const now = NOW + step * 1_000_000 + rand(1000);
    for (const i of tasks) {
      if (rand(3)) continue;
      const status = pick(["queued", "running", "running", "done", "done", "partial", "failed", "skipped", "deferred-quota", "waiting-batch"]);
      i.t = { ...i.t, status } as EtaInput["t"];
      if (status === "running") i.t.startedAt = now - rand(900_000);
      if (status === "done" || status === "partial" || status === "failed" || status === "skipped") {
        i.t.startedAt ??= now - 30_000 - rand(3_000_000);
        i.t.endedAt = now - rand(20_000);
        if (rand(3)) i.t.steps = rand(50);
      }
    }
    const input = JSON.parse(JSON.stringify(tasks)) as EtaInput[];
    const out = etaOf(input, now);
    let saved = "";
    try {
      saved = readFileSync(file, "utf8");
    } catch {
      // Nothing changed yet.
    }
    steps.push({
      now,
      inputs: input,
      out: { tasks: [...out.tasks.values()], categories: out.categories, runMinutes: [...out.runMinutes], ...(out.accuracy ? { accuracy: out.accuracy } : {}) },
      saved,
      records: etaAccuracy().length,
    });
  }
  cases.push({ fn: "eta", steps });
}
resetEtaMemory();
rmSync(dir, { recursive: true, force: true });

for (let run = 0; run < 20; run++) {
  const deltas = new InboxDeltas(3);
  const revs: string[] = [];
  let tasks: Array<{ id: string; title: string; n?: number }> = [];
  const polls: unknown[] = [];
  for (let step = 0; step < 10; step++) {
    if (rand(2)) tasks.push({ id: `t${step}`, title: pick(["a", "שלום", "quote \" and \\", "line\nbreak"]) });
    if (rand(3) === 0) tasks = tasks.slice(1);
    if (rand(3) === 0) tasks.reverse();
    if (tasks.length && rand(2)) tasks[rand(tasks.length)]!.n = rand(100);
    const rest = rand(4) === 0 ? {} : { counts: { queued: rand(2) }, relay: "x" };
    const since = revs.length && rand(5) ? pick(revs.slice(-4)) : rand(2) ? "unknown" : "";
    const answer = deltas.answer(rest, tasks, since);
    revs.push(answer.rev);
    polls.push({ rest, tasks: structuredClone(tasks), since, out: answer });
  }
  cases.push({ fn: "delta", polls });
}
writeGolden("task-eta", cases);
