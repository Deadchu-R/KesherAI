/** Golden fixtures of heavy-app.ts and heavy-route.ts for tests/engine_heavy.rs (K129). Made up. */
import { HeavyAppDetector, heavyReasons, programKey, resolveThresholds, type HeavySnapshot, type ProgramRule } from "../../../packages/core/src/heavy-app.js";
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
writeGolden("engine-heavy", cases);
