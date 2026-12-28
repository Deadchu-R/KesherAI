/** Golden cases for study_plans.rs (SD3.3): study-plans.ts, study-model.ts. Made-up data only. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";
import { StudyModelSwitch } from "../../../packages/core/src/study-model.js";
import { StudyPlans } from "../../../packages/core/src/study-plans.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const NOW = 1_800_000_000_000;
const DAY = 86_400_000;
mock.timers.enable({ apis: ["Date", "setTimeout"], now: NOW });
const dir = mkdtempSync(join(tmpdir(), "plans-"));
const file = join(dir, "study", "plans.json");
const step = (date: string, minutes: number, done?: boolean) => ({ date, minutes, text: "read", ...(done === undefined ? {} : { done }) });
const plan = (id: string, due: number, steps: unknown[] = []) => ({ id, title: `Made up ${id}`, course: "קורס", due, steps, createdAt: 5 });
const stored = JSON.stringify([
  plan("late", NOW + 5 * DAY, [step("2027-01-02", 30), step("2027-01-01", 45, false), step("2027-01-03", 10, true)]),
  plan("gone", NOW - 15 * DAY, [step("2027-01-02", 1)]),
  plan("edge", NOW - 14 * DAY),
  plan("recent", NOW - 13 * DAY, [step("2027-01-02", 20)]),
  plan("soon", NOW + DAY, [step("2027-01-01", 0.5)]),
  plan("same", NOW + DAY),
]);
for (const text of [null, "", "not json", '{"a":1}', "[]", stored]) {
  rmSync(join(dir, "study"), { recursive: true, force: true });
  const plans = new StudyPlans(file);
  const write = async () => {
    if (text === null) return rmSync(join(dir, "study"), { recursive: true, force: true });
    await plans.put(plan("x", NOW) as any);
    writeFileSync(file, text);
  };
  await write();
  add("read", { text }, { list: await plans.list(), busy: await plans.busy(), except: await plans.busy("late"), one: (await plans.get("soon")) ?? null });
  for (const p of [plan("new", NOW + 2 * DAY), plan("late", NOW + 9 * DAY)]) {
    await write();
    await plans.put(p as any);
    add("put", { text, plan: p, now: NOW }, readFileSync(file, "utf8"));
  }
  for (const id of ["soon", "nothing"]) {
    await write();
    await plans.remove(id);
    add("remove", { text, id }, readFileSync(file, "utf8"));
  }
}
rmSync(dir, { recursive: true, force: true });

/** One scripted run of the switch: what the engine says, then the operations. */
type Op = { use: string; fail?: boolean; stopAfter?: number; forceAfter?: number } | { tick: number } | { force: true };
const scripts: Array<{ loaded: string | null; busy: Array<string | null>; failLoad?: string[]; ops: Op[] }> = [
  { loaded: "m/a.gguf", busy: [], ops: [{ use: "m/a.gguf" }, { tick: 200_000 }] },
  { loaded: "m/a.gguf", busy: [], ops: [{ use: "m/he.gguf" }, { tick: 179_999 }, { tick: 1 }, { tick: 500_000 }] },
  { loaded: "m/a.gguf", busy: ["chat", "self-work", null], ops: [{ use: "m/he.gguf" }, { use: "m/he.gguf" }, { tick: 100_000 }, { use: "m/en.gguf" }, { tick: 200_000 }] },
  { loaded: "m/a.gguf", busy: ["chat", "chat", "chat", "chat"], ops: [{ use: "m/he.gguf", stopAfter: 2 }, { tick: 200_000 }, { use: "m/he.gguf", forceAfter: 1 }] },
  { loaded: null, busy: ["chat", null], ops: [{ use: "m/he.gguf" }, { tick: 200_000 }] },
  { loaded: "m/a.gguf", busy: ["chat"], ops: [{ force: true }, { use: "m/he.gguf" }] },
  { loaded: "m/a.gguf", busy: [], failLoad: ["m/he.gguf"], ops: [{ use: "m/he.gguf" }, { tick: 200_000 }, { use: "m/a.gguf" }, { tick: 200_000 }] },
  { loaded: "m/a.gguf", busy: [], ops: [{ use: "m/he.gguf", fail: true }, { tick: 180_000 }] },
  { loaded: "m/a.gguf", busy: [], failLoad: ["m/a.gguf"], ops: [{ use: "m/he.gguf" }, { tick: 180_000 }] },
];
for (const script of scripts) {
  let loaded = script.loaded ?? undefined;
  const busy = [...script.busy];
  const log: unknown[] = [];
  let waits = 0;
  let stop = 0;
  let force = 0;
  let aborted = new AbortController();
  const sw: StudyModelSwitch = new StudyModelSwitch({
    loaded: () => loaded,
    load: async (path) => {
      log.push({ load: path });
      if (script.failLoad?.includes(path)) throw new Error("no room");
      loaded = path;
    },
    busy: () => (busy.shift() ?? undefined) as "chat" | "self-work" | undefined,
    wait: async (ms) => {
      log.push({ wait: ms, status: sw.status() });
      mock.timers.tick(ms);
      waits++;
      if (waits === stop) aborted.abort();
      if (waits === force) sw.now();
    },
  });
  const start = Date.now();
  for (const op of script.ops) {
    waits = 0;
    aborted = new AbortController();
    if ("use" in op) {
      stop = op.stopAfter ?? 0;
      force = op.forceAfter ?? 0;
      await sw.use(op.use, async () => {
        log.push({ run: loaded ?? null, status: sw.status() });
        if (op.fail) throw new Error("work failed");
      }, aborted.signal).catch((e: Error) => log.push({ error: e.message }));
    } else if ("tick" in op) {
      mock.timers.tick(op.tick);
      for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    } else sw.now();
    log.push({ status: sw.status() });
  }
  add("switch", { ...script, start }, [...log]);
}
mock.timers.reset();
writeGolden("study-plans", cases);
