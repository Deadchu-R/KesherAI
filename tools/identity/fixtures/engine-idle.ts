/** Golden fixtures of GpuGuard's idle clocks, unloading and holds for tests/engine_idle.rs (K128). Made up. */
import { GpuGuard, GUARD_DEFAULTS, type Unloadable } from "../../../packages/core/src/gpu-guard.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
let now = 0;
Date.now = () => now;

const specs = [
  { name: "chat model", providers: ["llamacpp"], reload: true },
  { name: "embeddings", providers: ["embed"], idle: 5 },
  { name: "comfy", providers: ["comfyui"], idle: 2, stays: true, night: true },
  { name: "kept", providers: ["kept"], idle: 0 },
  { name: "busy", providers: ["busy"], idle: 1, busy: true },
  { name: "failing", providers: ["failing"], idle: 3, fails: true },
];
type Op = [string, (string | number)?];
const scripts: Op[][] = [
  [["check", 1], ["check", 2.5], ["check", 5.5], ["check", 11], ["before", "llamacpp"], ["check", 30], ["after", "llamacpp"], ["check", 39], ["check", 41]],
  [["before", "embed"], ["check", 60], ["after", "embed"], ["check", 64], ["touch", "embed"], ["check", 66], ["check", 70]],
  [["unloadLoaded"], ["before", "llamacpp"], ["after", "llamacpp"], ["unloadProvider", "llamacpp"], ["reload", "chat model"], ["free"]],
  [["game", "Doom"], ["before", "llamacpp"], ["exempt", "embed"], ["before", "embed"], ["check", 99]],
];
for (const ops of scripts) {
  now = 0;
  const loaded = specs.map(() => true);
  const guard = new GpuGuard(() => ({ ...GUARD_DEFAULTS, maxCpuPercent: 0, maxCpuTemp: 0 }), async () => "", () => undefined, async () => undefined, () => ({ used: 0, total: 1 }), "");
  specs.forEach((s, i) => {
    const item: Unloadable = {
      name: s.name,
      providers: s.providers,
      loaded: () => loaded[i]!,
      unload: async () => {
        if (s.fails) throw new Error("no");
        if (!s.stays) loaded[i] = false;
      },
      ...(s.reload ? { reload: async () => void (loaded[i] = true) } : {}),
      ...(s.idle !== undefined ? { idleMinutes: () => s.idle! } : {}),
      ...(s.night ? { ownIdleAtNight: true } : {}),
      ...(s.busy ? { busy: () => true } : {}),
      pids: () => [],
    };
    guard.add(item);
  });
  const seen: unknown[] = [];
  for (const [op, arg] of ops) {
    let answer: unknown = null;
    if (op === "check") {
      now = (arg as number) * 60_000;
      await guard.check();
    } else if (op === "before") {
      answer = await guard.before(arg as string).then(() => "go", () => "game");
    } else if (op === "after") guard.after(arg as string);
    else if (op === "touch") guard.touch(arg as string);
    else if (op === "unloadLoaded") answer = await guard.unloadLoaded();
    else if (op === "unloadProvider") answer = await guard.unloadProvider(arg as string);
    else if (op === "reload") await guard.reloadNamed([arg as string]);
    else if (op === "free") await guard.freeNow();
    else if (op === "game") guard.holdForGame(true, [arg as string]);
    else if (op === "exempt") guard.gameExempt = (p) => p === arg;
    seen.push([answer, loaded.map((l) => (l ? 1 : 0)).join(""), guard.anyLoaded(), guard.anyHeld(), guard.runningCount()]);
  }
  cases.push({ fn: "script", in: { ops }, out: seen });
}
writeGolden("engine-idle", cases);
process.exit(0);
