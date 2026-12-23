/** Golden fixtures of heavy-app.ts and heavy-route.ts for tests/engine_heavy.rs (K129). Made up. */
import { gameLogLine, mergeLightSettings, migrateGameMode, parseGpuCounters, HeavyAppDetector, heavyReasons, programKey, resolveThresholds, type HeavySnapshot, type ProgramRule } from "../../../packages/core/src/heavy-app.js";
import { choiceNote, forwardInput, heavyRefusal, mayRunHere, whyNotHere } from "../../../packages/core/src/heavy-route.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const name of ["C:\\Games\\Doom.EXE", " /usr/bin/llama-server.ex ", "a.e", "x.exe.bak", "", "dir/"]) add("key", { name }, programKey(name));
for (const saved of [{}, { vramMb: -5, gpuPct: 200, cpuOn: true, cpuSeconds: 3.6, ramGb: "8" }, { gpuPctAlone: 40.5, cpuPct: 0, ramOn: true, ramGb: 4 }]) add("thresholds", { saved }, resolveThresholds(saved as never));
const snapshot: HeavySnapshot = {
  games: ["Doom.exe", "doom", "chrome"],
  programs: ["Blender.exe", "node", "other"],
  fullscreen: "Video Player.exe",
  gpu: [{ name: "game.exe", vramMb: 900.4, gpuPct: 20.5 }, { name: "quiet", vramMb: 100, gpuPct: 90 }, { name: "nomem", vramMb: 0, gpuPct: 30 }, { name: "llama-server.ex", vramMb: 9000, gpuPct: 99 }],
  usage: [{ name: "enc", cpuPct: 60.5, cpuForS: 90, ramMb: 100 }, { name: "big", cpuPct: 1, cpuForS: 0, ramMb: 9000 }],
};
const rules: Array<Record<string, ProgramRule>> = [{}, { blender: "light", node: "light", doom: "ignore" }];
for (const s of [snapshot, { games: [] }, { games: [], fullscreen: "explorer.exe" }]) for (const programs of rules) for (const t of [{}, { cpuOn: true, ramOn: true }]) {
  add("reasons", { snapshot: s, rules: programs, thresholds: t }, heavyReasons(s, programs, resolveThresholds(t)));
}
let now = 0;
const detector = new HeavyAppDetector(() => now);
const looks = [["a"], [], ["a"], ["b"], ["c"], [], [], [], ["d"], [], []];
const steps = looks.map((games, i) => {
  now = i * 30_000;
  const state = detector.feed({ games }, {}, 60_000);
  return [state.heavy, state.apps, state.changed ?? null];
});
add("detector", { looks }, steps);
for (const he of [true, false]) {
  const lang = he ? "he" : "en";
  for (const reason of ["battery", "game", "pinned", "low-vram"]) {
    add("why", { reason, he }, whyNotHere({ reason } as never, lang));
    for (const kind of ["image", "video", "music", "3d", "chat", "code"]) for (const [target, name] of [["none", undefined], ["peer", "Big PC"], ["peer", undefined]]) {
      add("refusal", { target, reason, name: name ?? null, kind, he }, heavyRefusal({ target, reason, name } as never, kind as never, lang));
    }
    for (const target of ["here", "none", "peer"]) add("mayRun", { target, reason }, mayRunHere({ target, reason } as never));
  }
  for (const refused of [undefined, "unknown-computer", "offline", "light", "game-running", "too-small"]) for (const target of ["here", "peer", "none"]) for (const [asked, name] of [[undefined, undefined], ["Laptop", "Tower"]]) {
    add("note", { target, refused: refused ?? null, asked: asked ?? null, name: name ?? null, he }, choiceNote({ target, refused, asked, name } as never, lang));
  }
}
for (const input of [{ prompt: "x", download: true, "bad key": 1, n: 2.5, ok: false, list: [1], o: {}, nil: null, long: "y".repeat(10_005) }, Object.fromEntries(Array.from({ length: 35 }, (_, i) => [`k${i}`, i]))]) add("forward", { input }, forwardInput(input));
const full = { enabled: true, unloadGpu: true, keepCpuPool: true, pauseInbox: false, reloadWhenDone: false, programs: { a: "light" } };
for (const saved of [full, { ...full, keepCpuPool: false }, { ...full, chatOnCpu: true }, { v: 2, chatOnCpu: true }, { v: 2 }, { v: 3, chatOnCpu: true }, { v: 1, chatOnCpu: true }]) {
  const s = structuredClone(saved) as never;
  const changed = migrateGameMode(s);
  add("migrate", { saved }, { changed, saved: s });
}
const current = { enabled: true, releaseMinutes: 3, programs: { old: "ignore" }, thresholds: { vramMb: 700 } };
const bodies: unknown[] = [null, {}, { enabled: false, chatOnCpu: true, stopRuns: "no" }, { releaseMinutes: "7" }, { releaseMinutes: 99 }, { releaseMinutes: 0 }, { releaseMinutes: null }, { releaseMinutes: true }, { releaseMinutes: 2.5 }, { thresholds: { gpuPct: 200, cpuSeconds: 1.5, ramGb: "3", cpuOn: true, ramOn: 1 } }, { thresholds: [] }, { fullscreenOff: ["linux", "windows", "beos", "linux"] }, { programs: { "C:\\x\\Game.EXE": "light", game: "ignore", "": "light", bad: "maybe" } }, { programs: [] }];
for (const body of bodies) add("merge", { current, body }, mergeLightSettings(current as never, body));
const names = new Map([[12, "game.exe"]]);
const counters = [
  { mem: ["pid_12_luid_0\t1048576", "pid_13_x\t5242880", "nope\t1", "pid_12_b\tbad"], util: ["pid_12_engtype_3D\t10.5", "pid_12_engtype_Copy\t50", "PID_14_ENGTYPE_3d\t3", "pid_13_engtype_3D\t"] },
  { mem: [], util: [] },
];
for (const c of counters) add("counters", c, parseGpuCounters(c.mem, c.util, names));
for (const why of [[], [{ app: "GTA6", kind: "gpu", value: 85, vramMb: 9000.4 }], [{ app: "x", kind: "game" }], [{ app: "y", kind: "gpu" }]])
  for (const [unloaded, unloadOn] of [[[], true], [["chat model", "vision"], true], [[], false]] as Array<[string[], boolean]>) add("logLine", { why, unloaded, unloadOn }, gameLogLine(why as never, unloaded, unloadOn));
writeGolden("engine-heavy", cases);
