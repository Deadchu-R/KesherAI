/** Golden fixtures of gpu-guard.ts and heavy-gate.ts for kesher-core's tests/engine_guard.rs (K128, K129). Made up. */
import { cpuStage, parseSmi, shouldCool, systemHoldWords } from "../../../packages/core/src/gpu-guard.js";
import { HeavyGate } from "../../../packages/core/src/heavy-gate.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

const limits = [
  { maxRamPercent: 0, maxCpuPercent: 85, maxCpuTemp: 90, resumeCpuTemp: 80 },
  { maxRamPercent: 80, maxCpuPercent: 0, maxCpuTemp: 70 },
  { maxRamPercent: 0, maxCpuPercent: 50, maxCpuTemp: 0, slowCpuTemp: 60 },
  { maxRamPercent: 0, maxCpuPercent: 0, maxCpuTemp: 90, resumeCpuTemp: 95, slowCpuTemp: 88 },
];
for (const l of limits) for (const cpu of [10, 35.5, 66, 71, 76, 85, 99]) for (const [ramUsed, cpuTemp] of [[10, undefined], [75.5, 64], [81, 76], [20, 84], [20, 91]] as const) {
  const r = { ramUsed, ramTotal: 100, cpu, ...(cpuTemp === undefined ? {} : { cpuTemp }) };
  const stages = (["ok", "slow", "hold"] as const).map((was) => cpuStage(r, l, was));
  add("system", { ...r, ...l }, [systemHoldWords(r, l) ?? null, systemHoldWords(r, l, "x") ?? null, stages]);
}
for (const out of ["0, RTX 3090, 60, 90, 1000, 24576, 250.5, 350\r\n1, RTX 4070, 84, [N/A], 0, 12282, [N/A], [N/A]", "0, a, 50, 1, 2, 3", "x, a, 50, 1, 2, 3\n0, b, [N/A], 1, 2, 3\n\nshort, line", ""]) {
  const cards = parseSmi(out);
  add("parseSmi", { out }, cards);
  add("shouldCool", { out }, [shouldCool(cards, { maxTemp: 83, resumeTemp: 75 }, false), shouldCool(cards, { maxTemp: 83, resumeTemp: 50 }, true)]);
}

// The gate under a script of steps: who ran, who was refused, and what it shows after each step.
const scripts = [
  ["start a", "start b", "start c", "end a", "end b", "end c", "start d", "end d"],
  ["start a", "start b", "cancel b", "start c", "end a", "end c"],
  ["low", "start a", "fine", "start b", "start c", "start d", "low", "end b", "fine", "start e", "end e"],
];
for (const script of scripts) {
  const gate = new HeavyGate();
  const ends = new Map<string, () => void>();
  const aborts = new Map<string, AbortController>();
  const log: string[] = [];
  const out: unknown[] = [];
  for (const step of script) {
    const [verb, name] = step.split(" ") as [string, string];
    if (verb === "start") {
      const abort = new AbortController();
      aborts.set(name, abort);
      gate
        .run({ en: name, he: name }, () => new Promise<void>((done) => (log.push(`run ${name}`), ends.set(name, done))), abort.signal)
        .catch((e: Error) => log.push(`${e.name === "LowMemoryError" ? "refused" : "cancelled"} ${name}`));
    } else if (verb === "end") ends.get(name)!();
    else if (verb === "cancel") aborts.get(name)!.abort();
    else gate.setPressure(verb === "low" ? { en: "low", he: "low" } : undefined);
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    const s = gate.status();
    out.push([s.running?.en ?? null, s.waiting.map((w) => w.en), !!s.lowMemory, log.splice(0)]);
  }
  add("gate", { script }, out);
}
writeGolden("engine-guard", cases);
