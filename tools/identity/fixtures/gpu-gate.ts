/**
 * MD1.1 (docs/RUST_TASKS.md): a recording of who may take the graphics card, as the TypeScript decides it today: the
 * heavy-job gate (heavy-gate.ts) and the guard (gpu-guard.ts). Engines, card readings, memory and processor
 * temperature are stand-ins and the clock is the recording's own; no program or card is touched.
 *
 * Writes `gpu-gate.jsonl`; `packages/core/src/gpu-gate.scenarios.test.ts` holds it to the TypeScript. One line per part:
 * `rules` (the small pure decisions) and one line per story: each step with what happened to the engines and the
 * waiting work, then the guard's and the gate's state.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/gpu-gate.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The `guard` settings (read at each use), the clock, the local time zone (here UTC) and timers.
 * - The cards (`nvidia-smi` text), memory used and total, processor load and temperature.
 * - Each engine: name, providers, loaded, busy, unload, reload, used, own idle minutes, last used, process ids.
 * - Notices, "before use" (close left-over engines), the processor stage, "idle now", the list of local runs.
 * The processor's load is the computer's own, so the stories leave its percent limit off; `rules` covers it.
 */
import { mock } from "node:test";
import { writeGolden } from "../golden.mjs";

process.env.TZ = "UTC";
type Obj = Record<string, unknown>;
const T0 = Date.UTC(2026, 11, 28, 12, 0, 0);
const MIN = 60_000;
mock.timers.enable({ apis: ["setTimeout", "Date"], now: T0 });

const { HeavyGate, heavyGate, waitingFor, LOW_MEMORY } = await import("../../../packages/core/src/heavy-gate.js");
const g = await import("../../../packages/core/src/gpu-guard.js");

const settle = async () => {
  for (let i = 0; i < 30; i++) await new Promise((done) => setImmediate(done));
};
const lines: Obj[] = [];
const card = (temp: number, util = 0, index = 0) => `${index}, Example Card ${index}, ${temp}, ${util}, 1000, 8000, 50, 200`;
const GB = 1024 ** 3;

const cfg0 = { ...g.GUARD_DEFAULTS, maxCpuPercent: 0, maxCpuTemp: 0, maxRamPercent: 0, gentle: false, unloadAfterMinutes: 10 };

{
  const smis = [`${card(60, 5)}\n${card(84, 90, 1)}`, "0, Example, [N/A], 1, 2, 3", "0, Example, 50, [N/A], [N/A], 8000, [N/A], [N/A]", "bad line", ""];
  const cool: Array<[number[], boolean]> = [[[], true], [[82], false], [[83], false], [[75], true], [[74], true], [[60, 90], false]];
  const sys = (cpu: number, cpuTemp?: number, ramUsed = 0) => ({ ramUsed: ramUsed * GB, ramTotal: 100 * GB, cpu, ...(cpuTemp === undefined ? {} : { cpuTemp }) });
  const readings = [sys(0), sys(84, 70), sys(85, 70), sys(99), sys(10, 89), sys(10, 90), sys(10, 83), sys(10, 82), sys(10, undefined, 91), sys(10, undefined, 90), sys(90, 95, 95)];
  const limits = { maxRamPercent: 90, ...g.CPU_SAFE };
  lines.push({
    part: "rules",
    defaults: g.GUARD_DEFAULTS,
    cpuSafe: g.CPU_SAFE,
    smi: smis.map((text) => ({ text, cards: g.parseSmi(text) })),
    cool: cool.map(([temps, was]) => ({ temps, was, cooling: g.shouldCool(temps.map((temp) => ({ temp }) as never), cfg0, was) })),
    system: readings.map((r) => ({
      reading: r,
      hold: g.systemHold(r, limits) ?? null,
      still: g.systemHold(r, limits, "the processor is hot") ?? null,
      words: g.systemHoldWords(r, limits) ?? null,
      stage: (["ok", "slow", "hold"] as const).map((was) => g.cpuStage(r, limits, was)),
    })),
    waitingFor: [waitingFor({ en: "a build", he: "בנייה" }, false), waitingFor({ en: "a build", he: "בנייה" }, true)],
    lowMemory: LOW_MEMORY,
  });
}

// ---------- the gate alone ----------

{
  mock.timers.setTime(T0);
  const gate = new HeavyGate();
  const events: unknown[] = [];
  const release = new Map<string, (fail?: boolean) => void>();
  const aborts = new Map<string, AbortController>();
  const steps: unknown[] = [];
  const label = (name: string) => ({ en: name, he: `${name} (he)` });
  const start = (name: string, inner?: string, abortedAlready = false) => {
    const ac = new AbortController();
    if (abortedAlready) ac.abort();
    aborts.set(name, ac);
    gate
      .run(label(name), async () => {
        events.push(`${name} runs`);
        if (inner) await gate.run(label(inner), () => void events.push(`${inner} runs inside ${name}`));
        await new Promise<void>((done, fail) => release.set(name, (bad) => (bad ? fail(new Error(`${name} failed`)) : done())));
        return name;
      }, ac.signal)
      .then((out) => events.push(`${out} done`), (e: Error & { statusCode?: number; he?: string }) => events.push({ [name]: e.message, ...(e.he ? { he: e.he, status: e.statusCode } : {}) }));
  };
  const story: Array<[string, () => void]> = [
    ["a starts", () => start("a", "a-inner")], ["b waits", () => start("b")], ["c waits", () => start("c")], ["d waits", () => start("d")],
    ["c gives up", () => aborts.get("c")!.abort()], ["e is cancelled before", () => start("e", undefined, true)], ["a ends", () => release.get("a")!()],
    ["memory is low", () => gate.setPressure(LOW_MEMORY)], ["f is refused", () => start("f")], ["b fails", () => release.get("b")!(true)],
    ["memory is fine", () => gate.setPressure(undefined)], ["g starts", () => start("g")], ["g ends", () => release.get("g")!()],
  ];
  for (const [what, act] of story) {
    act();
    await settle();
    mock.timers.setTime(Date.now() + 1000);
    steps.push({ what, events: events.splice(0), status: gate.status(), running: gate.runningLabel() ?? null });
  }
  lines.push({ part: "gate", steps });
}

// ---------- the guard with stand-in engines ----------

interface EngineSpec {
  name: string;
  providers: string[];
  loaded?: boolean;
  noReload?: boolean;
  idle?: number;
  ownIdleAtNight?: boolean;
  /** Unload throws / reload throws / stays loaded after unload. */
  unloadFails?: boolean;
  reloadFails?: boolean;
  staysLoaded?: boolean;
}
const ENGINES: EngineSpec[] = [
  { name: "chat model", providers: ["llamacpp"], loaded: true },
  { name: "ComfyUI", providers: ["comfyui"], loaded: true, idle: 5 },
  { name: "small model", providers: ["llamacpp-cpu"], loaded: true, idle: 0 },
];
type Step = [string, unknown?, unknown?];

async function story(name: string, o: { config?: Obj; engines?: EngineSpec[]; smi?: string | null }, steps: Step[]): Promise<void> {
  mock.timers.setTime(T0);
  let config = { ...cfg0, ...(o.config ?? {}) };
  let smi: string | null = o.smi === undefined ? card(50) : o.smi;
  let memory = 10;
  let temp: number | undefined = 40;
  const events: unknown[] = [];
  const read = Object.assign(async () => temp, { cheap: true });
  const guard = new g.GpuGuard(
    () => config,
    async () => {
      if (smi === null) throw new Error("no nvidia-smi");
      return smi;
    },
    (text) => void events.push({ notice: text }),
    read,
    () => ({ used: memory * GB, total: 100 * GB }),
    "",
  );
  const engines = new Map((o.engines ?? ENGINES).map((spec) => [spec.name, { spec, loaded: !!spec.loaded, busy: false, idle: spec.idle, lastUsed: 0 }]));
  for (const e of engines.values()) {
    guard.add({
      name: e.spec.name,
      providers: e.spec.providers,
      loaded: () => e.loaded,
      unload: async () => {
        events.push(`unload ${e.spec.name}`);
        if (e.spec.unloadFails) throw new Error("stuck");
        if (!e.spec.staysLoaded) e.loaded = false;
      },
      ...(e.spec.noReload
        ? {}
        : {
            reload: async () => {
              events.push(`reload ${e.spec.name}`);
              if (e.spec.reloadFails) throw new Error(`${e.spec.name} did not load`);
              e.loaded = true;
            },
          }),
      used: () => void events.push(`used ${e.spec.name}`),
      ...(e.spec.idle === undefined ? {} : { idleMinutes: () => e.idle! }),
      ...(e.spec.ownIdleAtNight ? { ownIdleAtNight: true } : {}),
      busy: () => e.busy,
      lastUsed: () => e.lastUsed,
      pids: () => [],
    });
  }
  guard.onIdle = () => void events.push("idle");
  guard.onCpuStage = (stage) => void (stage === "ok" || events.push({ cpuStage: stage }));
  const release = new Map<string, () => void>();
  const aborts = new Map<string, AbortController>();
  const out: unknown[] = [];
  for (const [op, a, b] of steps) {
    let result: unknown;
    if (op === "before") {
      // a: the provider; b: a name for this request.
      const id = String(b ?? a);
      const ac = new AbortController();
      aborts.set(id, ac);
      guard.before(a as string, ac.signal).then(
        () => events.push(`${id} may start`),
        (e: Error) => events.push({ [id]: e.message, error: e.name }),
      );
    } else if (op === "abort") aborts.get(a as string)!.abort();
    else if (op === "after") guard.after(a as string | undefined);
    else if (op === "heavy") {
      const id = String(b);
      guard.heavy(a as string, "comfyui", () => new Promise<void>((done) => (events.push(`${id} runs`), release.set(id, done)))).then(() => events.push(`${id} done`), (e: Error) => events.push({ [id]: e.message }));
    } else if (op === "finish") release.get(a as string)!();
    else if (op === "tick") mock.timers.tick(a as number);
    else if (op === "set") {
      const set = a as { smi?: string | null; memory?: number; temp?: number; config?: Obj };
      if (set.smi !== undefined) smi = set.smi;
      if (set.memory !== undefined) memory = set.memory;
      if (set.temp !== undefined) temp = set.temp;
      if (set.config) config = { ...config, ...set.config };
    } else if (op === "engine") Object.assign(engines.get(a as string)!, b as Obj);
    else if (op === "idleDue") result = guard.idleDue().map((i) => i.name);
    else if (op === "beforeUse") guard.beforeUse = async () => void events.push("closed left-over engines");
    else if (op === "exempt") guard.gameExempt = (p) => p === a;
    else {
      const fn = guard[op as "check"] as unknown as (...args: unknown[]) => unknown;
      result = await fn.call(guard, ...[a, b].filter((x) => x !== undefined));
    }
    await settle();
    const s = guard.status();
    out.push({
      step: [op, a, b].filter((x) => x !== undefined),
      ...(result === undefined ? {} : { result }),
      ...(events.length ? { events: events.splice(0) } : {}),
      state: {
        running: s.running, waiting: s.waiting, paused: s.paused, cooling: s.cooling, stage: s.cpuStage, game: guard.gameMode, othersBusy: guard.othersBusy(),
        ...(s.systemHold ? { hold: s.systemHold, holdHe: s.systemHoldHe } : {}),
        ...(s.lastUnload ? { lastUnload: s.lastUnload } : {}),
        loaded: [...engines.values()].filter((e) => e.loaded).map((e) => e.spec.name),
        gate: heavyGate.status(),
      },
    });
  }
  guard.stop();
  lines.push({ part: "guard", name, options: o, steps: out });
}

await story("a request loads its engine again", {}, [["check"], ["unloadLoaded"], ["before", "llamacpp"], ["after", "llamacpp"], ["before", "other-provider"], ["after"], ["after"]]);
await story("a reload fails", { engines: [{ name: "chat model", providers: ["llamacpp"], reloadFails: true }] }, [["before", "llamacpp"]]);
await story("paused", {}, [["setPaused", true], ["before", "llamacpp", "first"], ["before", "comfyui", "second"], ["tick", 5000], ["abort", "second"], ["setPaused", false], ["after", "llamacpp"]]);
await story("paused, then the guard is switched off", {}, [["setPaused", true], ["before", "llamacpp"], ["set", { config: { enabled: false } }], ["tick", 5000], ["after", "llamacpp"]]);
await story("guard off", { config: { enabled: false } }, [["setPaused", true], ["before", "llamacpp"], ["after", "llamacpp"]]);
await story("a hot card", {}, [["set", { smi: card(83, 100) }], ["check"], ["before", "llamacpp"], ["set", { smi: card(76) }], ["check"], ["tick", 5000], ["set", { smi: card(74) }], ["check"], ["after", "llamacpp"]]);
await story("another program works the card", { smi: card(50, 60) }, [["check"], ["before", "llamacpp"], ["after", "llamacpp"]]);
await story("no card reader", { smi: null }, [["check"], ["set", { smi: card(99) }], ["check"]]);
await story("memory is short", { config: { maxRamPercent: 90 } }, [["set", { memory: 95 }], ["check"], ["before", "llamacpp"], ["set", { memory: 50 }], ["check"], ["after", "llamacpp"]]);
await story("memory is short while work runs", { config: { maxRamPercent: 90 } }, [["before", "comfyui"], ["set", { memory: 95 }], ["check"], ["after", "comfyui"]]);
await story("a hot processor", { config: { maxCpuTemp: 90, resumeCpuTemp: 80 } }, [["set", { temp: 86 }], ["check"], ["set", { temp: 91 }], ["check"], ["before", "llamacpp"], ["set", { temp: 82 }], ["check"], ["set", { temp: 79 }], ["check"], ["after", "llamacpp"]]);
await story("a game plays", {}, [["holdForPlay", true], ["before", "llamacpp"], ["unloadProvider", "comfyui"], ["holdForPlay", false], ["after", "llamacpp"]]);
await story("the full game mode", {}, [["setPaused", true], ["before", "llamacpp", "waiting"], ["holdForGame", true, ["Example Game"]], ["tick", 5000], ["setPaused", false], ["exempt", "llamacpp-cpu"], ["before", "comfyui", "refused"], ["before", "llamacpp-cpu", "small"], ["anyLoaded"], ["anyHeld"], ["holdForGame", false], ["before", "comfyui", "later"]]);
await story("idle engines are unloaded", {}, [["idleDue"], ["tick", 5 * MIN], ["idleDue"], ["tick", 1], ["check"], ["tick", 5 * MIN], ["check"], ["tick", 60 * MIN], ["check"]]);
await story("never under work", {}, [["before", "llamacpp"], ["tick", 30 * MIN], ["check"], ["after", "llamacpp"], ["tick", 6 * MIN], ["engine", "ComfyUI", { busy: true }], ["check"], ["unloadLoaded"], ["freeNow"], ["anyLoaded"], ["anyHeld"]]);
await story("used lately", {}, [["tick", 4 * MIN], ["touch", "comfyui"], ["tick", 2 * MIN], ["idleDue"], ["engine", "chat model", { lastUsed: T0 + 6 * MIN }], ["tick", 5 * MIN], ["idleDue"], ["check"]]);
await story("unload hours", { config: { unloadHours: { enabled: true, rows: [{ id: "n", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "11:00", to: "13:00" }] } }, engines: [...ENGINES, { name: "game model", providers: ["game"], loaded: true, idle: 30, ownIdleAtNight: true }] }, [["tick", 2 * MIN], ["idleDue"], ["check"], ["tick", 30 * MIN], ["check"]]);
await story("unload fails or does not free", { engines: [{ name: "stuck", providers: ["a"], loaded: true, unloadFails: true }, { name: "program stays", providers: ["b"], loaded: true, staysLoaded: true }, { name: "cannot come back", providers: ["c"], loaded: true, noReload: true }] }, [["unloadLoaded"], ["reloadNamed", ["cannot come back", "program stays"]], ["before", "c"], ["after", "c"], ["tick", 11 * MIN], ["check"], ["idleDue"], ["unloadProvider", "a"]]);
await story("left-over engines are closed first", {}, [["beforeUse"], ["before", "llamacpp", "one"], ["before", "llamacpp", "two"], ["tick", 30_001], ["before", "llamacpp", "three"]]);
await story("one heavy job at a time", {}, [["heavy", "generateImage", "picture"], ["heavy", "generateVideo", "video"], ["finish", "picture"], ["finish", "video"]]);

mock.timers.reset();
writeGolden("gpu-gate", lines);
