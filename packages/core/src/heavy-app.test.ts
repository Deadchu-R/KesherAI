import { test } from "node:test";
import { GameSignal } from "./game-signal.js";
import assert from "node:assert/strict";
import { BACK_SHOW_MS, HeavyAppDetector, LightProfile, LIGHT_DEFAULTS, LIGHT_DEFAULTS_V1, RELOAD_DELAY_MS, migrateGameMode, gameLogLine, heavyHits, heavyReasons, resolveThresholds, THRESHOLD_DEFAULTS, mergeLightSettings, parseGpuCounters, programKey, type HeavySnapshot, type LightProfileSettings } from "./heavy-app.js";

const none: HeavySnapshot = { games: [] };
/** The defaults with the old one-minute release, so the timings below stay as they were. */
const QUICK: LightProfileSettings = { ...LIGHT_DEFAULTS, releaseMinutes: 1 };

test("rules: a game, a full-screen app, a program set to light, a heavy graphics user; allow-list and ignore", () => {
  assert.deepEqual(heavyHits({ games: ["Slay the Spire 2"] }, {}), ["Slay the Spire 2"]);
  assert.deepEqual(heavyHits({ games: [], fullscreen: "Blender" }, {}), ["Blender"]);
  assert.deepEqual(heavyHits({ games: [], fullscreen: "chrome" }, {}), [], "browsers on the allow-list never count");
  assert.deepEqual(heavyHits({ games: [], fullscreen: "blender" }, { blender: "ignore" }), []);
  assert.deepEqual(heavyHits({ games: ["Slay the Spire 2"] }, { "slay the spire 2": "ignore" }), []);
  assert.deepEqual(heavyHits({ games: [], programs: ["Blender.exe", "notepad"] }, { blender: "light" }), ["Blender"]);
  const gpu = (vramMb: number, gpuPct: number, name = "render.exe") => ({ games: [], gpu: [{ name, vramMb, gpuPct }] });
  assert.deepEqual(heavyHits(gpu(600, 40), {}), ["render"]);
  assert.deepEqual(heavyHits(gpu(400, 90), {}), [], "needs more than 500 MB");
  assert.deepEqual(heavyHits(gpu(900, 10), {}), [], "needs more than 30% 3D");
  assert.deepEqual(heavyHits(gpu(9000, 90, "llama-server.exe"), {}), [], "KesherAI's own engines never count");
  // nvidia-smi pmon cuts names to 15 characters (found 13.12: the engine paused local work as a "game").
  assert.deepEqual(heavyHits(gpu(9000, 90, "llama-server.ex"), {}), [], "a cut-off name is still KesherAI's engine");
  assert.equal(programKey("llama-server.ex"), "llama-server");
  assert.equal(programKey("C:\\Games\\GTA5.exe"), "gta5");
  assert.deepEqual(heavyHits({ games: ["A"], fullscreen: "a.exe" }, {}), ["A"], "one entry per program");
});

test("hysteresis: heavy after 2 looks in a row, light after 60 s quiet", () => {
  let now = 0;
  const d = new HeavyAppDetector(() => now);
  const game: HeavySnapshot = { games: ["G"] };
  assert.equal(d.feed(game).heavy, false, "one look is not enough");
  assert.equal(d.feed(none).heavy, false);
  assert.equal(d.feed(game).heavy, false, "the streak restarted");
  now += 10_000;
  const on = d.feed(game);
  assert.deepEqual([on.heavy, on.changed, on.apps], [true, "on", ["G"]]);
  assert.equal(d.feed(game).changed, undefined, "no repeat");
  now += 10_000;
  assert.equal(d.feed(none).heavy, true);
  now += 59_000;
  assert.equal(d.feed(none).heavy, true, "59 s quiet is not 60");
  now += 1_000;
  const off = d.feed(none);
  assert.deepEqual([off.heavy, off.changed], [false, "off"]);
  // A blip inside the quiet minute restarts it.
  d.feed(game); d.feed(game);
  now += 50_000; d.feed(none);
  now += 30_000; d.feed(game);
  now += 50_000;
  assert.equal(d.feed(none).heavy, true);
});

test("the controller unloads on heavy, reloads only when asked, and the holds follow the settings", async () => {
  let now = 0;
  const calls: string[] = [];
  const timers: Array<() => void> = [];
  let snap: HeavySnapshot = { games: ["G"] };
  let s: LightProfileSettings = { ...QUICK, reloadWhenDone: false };
  const lp = new LightProfile({
    settings: () => s,
    now: () => now,
    look: async () => snap,
    schedule: (fn) => (timers.push(fn), () => void timers.splice(timers.indexOf(fn), 1)),
    actions: { unloadGpu: async () => (calls.push("unload"), ["chat model"]), reloadGpu: async (n) => void calls.push(`reload ${n.join()}`) },
  });
  await lp.tick();
  assert.equal(lp.active(), false);
  assert.deepEqual((await lp.tick()).apps, ["G"]);
  assert.deepEqual(calls, ["unload"]);
  assert.deepEqual(lp.pausesInbox(), ["G"]);
  assert.deepEqual(lp.pausesCpuPool(), ["G"]);
  s = { ...s, pauseInbox: false, keepCpuPool: true };
  assert.deepEqual([lp.pausesInbox(), lp.pausesCpuPool()], [[], []]);
  snap = none;
  await lp.tick();
  now += 61_000;
  const st = await lp.tick();
  assert.equal(st.on, false);
  assert.deepEqual(calls, ["unload"], "nothing reloads by itself");
  // With "reload when done" on: a minute after the game closes, not at once.
  s = { ...s, reloadWhenDone: true };
  snap = { games: ["G"] };
  await lp.tick(); await lp.tick();
  snap = none;
  await lp.tick();
  now += 61_000;
  const off = await lp.tick();
  assert.deepEqual(calls, ["unload", "unload"], "not yet");
  assert.equal(off.reloadAt, now + RELOAD_DELAY_MS);
  timers.shift()!();
  assert.deepEqual(calls, ["unload", "unload", "reload chat model"]);
  // Turned off while heavy: it lets go at once (the reload is still a minute away).
  snap = { games: ["G"] };
  await lp.tick(); await lp.tick();
  s = { ...s, enabled: false };
  assert.equal((await lp.tick()).on, false);
  assert.equal(calls.at(-1), "unload");
  assert.equal(timers.length, 1);
});

test("full game mode: new defaults, CPU models and local work stop, status says what was freed and what waits", async () => {
  assert.deepEqual([LIGHT_DEFAULTS.unloadGpu, LIGHT_DEFAULTS.keepCpuPool, LIGHT_DEFAULTS.pauseInbox, LIGHT_DEFAULTS.reloadWhenDone], [true, false, true, true]);
  let now = 0;
  const log: string[] = [];
  const timers: Array<() => void> = [];
  let snap: HeavySnapshot = { games: ["G"] };
  const lp = new LightProfile({
    settings: () => QUICK,
    now: () => now,
    look: async () => snap,
    schedule: (fn) => (timers.push(fn), () => void timers.splice(timers.indexOf(fn), 1)),
    actions: {
      unloadGpu: async () => ["chat model", "ComfyUI"],
      reloadGpu: async (n) => void log.push(`reload ${n.join()}`),
      stopCpu: async (on) => (log.push(`cpu ${on}`), on ? ["watchdog", "translator"] : []),
      holdLocal: (on) => void log.push(`local ${on}`),
    },
  });
  await lp.tick();
  const on = await lp.tick();
  assert.deepEqual(on.freed, ["chat model", "ComfyUI", "watchdog", "translator"]);
  assert.deepEqual(on.waits, ["local-work", "cpu-models"]);
  await lp.tick();
  assert.deepEqual(log, ["cpu true", "local true"], "each hold is applied once");
  // Closed: the holds go at once; the chat model returns a minute later, and a game within that minute keeps it on the list.
  snap = none;
  await lp.tick();
  now += 61_000;
  const off = await lp.tick();
  assert.deepEqual([off.waits, off.freed], [[], []]);
  assert.deepEqual(log, ["cpu true", "local true", "cpu false", "local false"]);
  snap = { games: ["G"] };
  await lp.tick(); await lp.tick();
  assert.equal(timers.length, 0, "the pending reload was cancelled");
  assert.deepEqual((await lp.status()).freed.slice(0, 2), ["chat model", "ComfyUI"]);
});

test("saved settings equal to the old defaults move to the full game mode, once; a changed setting stays", () => {
  const old = { ...LIGHT_DEFAULTS_V1, programs: {} } as LightProfileSettings;
  assert.equal(migrateGameMode(old), true);
  assert.deepEqual([old.keepCpuPool, old.pauseInbox, old.reloadWhenDone, old.v], [false, true, true, 3]);
  const own = { ...LIGHT_DEFAULTS_V1, unloadGpu: false, programs: {} } as LightProfileSettings;
  migrateGameMode(own);
  assert.deepEqual([own.keepCpuPool, own.pauseInbox, own.reloadWhenDone], [true, false, false], "a user's own choice is not touched");
  const again = { ...LIGHT_DEFAULTS_V1, programs: {}, v: 3 } as LightProfileSettings;
  assert.equal(migrateGameMode(again), false, "after the migration the old values are the user's choice");
  assert.equal(again.keepCpuPool, true);
});

test("settings validation: unknown and badly typed fields are ignored, program names cleaned", () => {
  const m = mergeLightSettings(LIGHT_DEFAULTS, { enabled: "yes", pauseInbox: true, bogus: 1, programs: { "C:\\Games\\Blender.EXE": "light", x: "kill", "": "light", Game: "ignore" } });
  assert.equal(m.enabled, true, "a string is not a boolean");
  assert.equal(m.pauseInbox, true);
  assert.deepEqual(m.programs, { blender: "light", game: "ignore" });
  assert.deepEqual(mergeLightSettings(m, null), m);
  assert.deepEqual(mergeLightSettings(m, { programs: [] }).programs, m.programs, "an array is not a list");
  const many = Object.fromEntries(Array.from({ length: 300 }, (_, i) => [`p${i}`, "light"]));
  assert.equal(Object.keys(mergeLightSettings(LIGHT_DEFAULTS, { programs: many }).programs).length, 200);
  assert.equal(programKey(" /usr/bin/Foo.exe "), "foo");
});

test("GPU counters: memory and 3D engine use are joined by process id", () => {
  const out = parseGpuCounters(
    ["pid_10_luid_0x0_phys_0\t1073741824"],
    ["pid_10_luid_0x0_phys_0_eng_0_engtype_3D\t45.5", "pid_10_luid_0x0_phys_0_eng_1_engtype_VideoDecode\t90", "pid_11_luid_0x0_phys_0_eng_0_engtype_3D\t5"],
    new Map([[10, "game"]]),
  );
  assert.deepEqual(out.find((p) => p.name === "game"), { name: "game", vramMb: 1024, gpuPct: 45.5 });
  assert.equal(out.length, 2);
});

test("after the game: \"the models are back\" once the chat model loaded back, gone after 10 minutes or a new game", async () => {
  let now = 0;
  const timers: Array<() => void> = [];
  let snap: HeavySnapshot = { games: ["G"] };
  const lp = new LightProfile({
    settings: () => QUICK,
    now: () => now,
    look: async () => snap,
    schedule: (fn) => (timers.push(fn), () => void timers.splice(timers.indexOf(fn), 1)),
    actions: { unloadGpu: async () => ["chat model"], reloadGpu: async () => undefined, stopCpu: async () => [], holdLocal: () => undefined },
  });
  await lp.tick(); await lp.tick();
  snap = none;
  await lp.tick();
  now += 61_000;
  const off = await lp.tick();
  assert.equal(off.back, undefined, "not before the chat model is back");
  assert.ok(off.reloadAt);
  timers.shift()!();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(lp.status().back, { at: now, models: ["chat model"] });
  now += BACK_SHOW_MS + 1;
  assert.equal(lp.status().back, undefined);
  // Nothing to load back (reload off): the line comes at once; a new game clears it.
  const quick = new LightProfile({ settings: () => ({ ...QUICK, reloadWhenDone: false }), now: () => now, look: async () => snap, actions: { unloadGpu: async () => ["m"], reloadGpu: async () => undefined } });
  snap = { games: ["G"] };
  await quick.tick(); await quick.tick();
  snap = none;
  await quick.tick();
  now += 61_000;
  assert.deepEqual((await quick.tick()).back?.models, []);
  snap = { games: ["G"] };
  await quick.tick(); await quick.tick();
  assert.equal(quick.status().back, undefined);
});

test("chat on the small CPU model: the stop keeps the chat roles, follows the setting, and the status says so", async () => {
  let s: LightProfileSettings = { ...QUICK, chatOnCpu: true };
  const stops: string[] = [];
  const lp = new LightProfile({
    settings: () => s,
    look: async () => ({ games: ["G"] }),
    actions: {
      unloadGpu: async () => [],
      reloadGpu: async () => undefined,
      stopCpu: async (on, keep) => (stops.push(`${on}:${(keep ?? []).join("+")}`), []),
    },
  });
  assert.deepEqual(lp.chatsOnCpu(), [], "not while the computer is free");
  await lp.tick();
  const st = await lp.tick();
  assert.equal(st.chatOnCpu, true);
  assert.deepEqual(lp.chatsOnCpu(), ["G"]);
  assert.deepEqual(stops, ["true:chat+gate"]);
  // Turned off during the game: the pool is stopped for every role.
  s = { ...s, chatOnCpu: false };
  assert.equal((await lp.tick()).chatOnCpu, false);
  assert.deepEqual(stops, ["true:chat+gate", "true:"]);
  // The CPU pool kept running anyway: nothing to stop or keep.
  s = { ...s, chatOnCpu: true, keepCpuPool: true };
  await lp.tick();
  assert.deepEqual(stops.at(-1), "false:", "the pool is let go; chat still goes to the small model");
  assert.deepEqual(lp.chatsOnCpu(), ["G"]);
});

test("the setting merges as a boolean and defaults off (no local model while a game runs)", () => {
  assert.equal(LIGHT_DEFAULTS.chatOnCpu, false);
  assert.equal(mergeLightSettings(LIGHT_DEFAULTS, { chatOnCpu: true }).chatOnCpu, true);
  assert.equal(mergeLightSettings(LIGHT_DEFAULTS, { chatOnCpu: "no" }).chatOnCpu, false);
});

test("saved settings from v2 move to v3: the chat models no longer stay on the CPU while a game runs", () => {
  const v2 = { ...LIGHT_DEFAULTS, chatOnCpu: true, v: 2 } as LightProfileSettings;
  assert.equal(migrateGameMode(v2), true);
  assert.deepEqual([v2.chatOnCpu, v2.v], [false, 3]);
});

test("the model processes run at a lower priority while heavy and get theirs back after", async () => {
  let now = 0;
  const calls: string[] = [];
  let snap: HeavySnapshot = { games: ["G"] };
  const lp = new LightProfile({
    settings: () => ({ ...QUICK, reloadWhenDone: false }),
    now: () => now,
    look: async () => snap,
    actions: { unloadGpu: async () => [], reloadGpu: async () => undefined, lowPriority: (on) => void calls.push(on ? "low" : "back") },
  });
  await lp.tick();
  assert.deepEqual(calls, [], "not heavy yet");
  await lp.tick();
  await lp.tick();
  assert.deepEqual(calls, ["low", "low"], "on every heavy look (a model started during the game is lowered too)");
  snap = none;
  now = 61_000;
  await lp.tick();
  now = 122_000;
  await lp.tick();
  assert.equal(lp.active(), false);
  assert.equal(calls.at(-1), "back", "given back once the profile ends");
  assert.equal(calls.filter((c) => c === "back").length, 1);
});

test("graphics rule on Windows (WDDM, memory not reported): 3D use alone at 30% or more counts", () => {
  const gpu = (vramMb: number, gpuPct: number, name = "GTA5.exe") => ({ games: [], gpu: [{ name, vramMb, gpuPct }] });
  assert.deepEqual(heavyHits(gpu(0, 75), {}), ["GTA5"]);
  assert.deepEqual(heavyHits(gpu(0, 20), {}), [], "under 30% with unknown memory");
  assert.deepEqual(heavyHits(gpu(0, 95, "llama-server"), {}), [], "never KesherAI's own");
});

test("a game: the shared signal is set, the local run is paused first, models freed again if one comes back, all released after the chosen minutes", async () => {
  const { GameSignal } = await import("./game-signal.js");
  let now = 0;
  const calls: string[] = [];
  let snap: HeavySnapshot = { games: ["GTA5"] };
  let loaded = false;
  const signal = new GameSignal(() => now);
  const lp = new LightProfile({
    settings: () => ({ ...LIGHT_DEFAULTS, reloadWhenDone: false }),
    now: () => now,
    look: async () => snap,
    signal,
    schedule: () => () => undefined,
    actions: {
      unloadGpu: async () => (calls.push("unload"), (loaded = false), ["chat model"]),
      reloadGpu: async () => undefined,
      gpuLoaded: () => loaded,
      stopRuns: async (on, apps) => (calls.push(`runs ${on} ${apps.join()}`), on ? ["self-work: x"] : []),
      holdLocal: (on) => void calls.push(`hold ${on}`),
    },
  });
  await lp.tick();
  assert.equal(signal.active(), false, "one look is not enough");
  const on = await lp.tick();
  assert.deepEqual(calls, ["runs true GTA5", "unload", "hold true"]);
  assert.deepEqual([signal.active(), signal.blocksLocal(), on.runsPaused, on.releaseMinutes], [true, true, ["self-work: x"], 3]);
  // A model loaded outside the guard during the game is freed at the next look.
  loaded = true;
  await lp.tick();
  assert.equal(calls.at(-1), "unload");
  snap = none;
  await lp.tick();
  now += 2 * 60_000 + 59_000;
  assert.equal((await lp.tick()).on, true, "still on before 3 minutes");
  now += 1_000;
  const off = await lp.tick();
  assert.deepEqual([off.on, signal.active(), off.runsPaused], [false, false, []]);
  assert.deepEqual(calls.slice(-2), ["hold false", "runs false "]);
  // The switch off: the run is left alone.
  const kept: string[] = [];
  const lp2 = new LightProfile({ settings: () => ({ ...LIGHT_DEFAULTS, stopRuns: false }), look: async () => ({ games: ["G"] }), actions: { unloadGpu: async () => [], reloadGpu: async () => undefined, stopRuns: async () => (kept.push("x"), []) } });
  await lp2.tick(); await lp2.tick();
  assert.deepEqual(kept, []);
});

test("settings: stop runs and the release minutes are merged and checked", () => {
  assert.deepEqual([LIGHT_DEFAULTS.stopRuns, LIGHT_DEFAULTS.releaseMinutes], [true, 3]);
  const m = mergeLightSettings(LIGHT_DEFAULTS, { stopRuns: false, releaseMinutes: 99 });
  assert.deepEqual([m.stopRuns, m.releaseMinutes], [false, 30]);
  assert.equal(mergeLightSettings(LIGHT_DEFAULTS, { stopRuns: "no" }).stopRuns, true);
});

test("LosslessScaling alone is not a game, but a rule can still make it count", () => {
  assert.deepEqual(heavyHits({ games: ["LosslessScaling.exe"] }, {}), []);
  assert.deepEqual(heavyHits({ games: ["LosslessScaling.exe", "GTA5.exe"] }, {}), ["GTA5"]);
  assert.deepEqual(heavyHits({ games: ["LosslessScaling.exe"] }, { losslessscaling: "light" }), ["LosslessScaling"]);
});

test("thresholds: the defaults are today's numbers, CPU and RAM rules are off, a missing or broken saved value falls back", () => {
  assert.deepEqual(resolveThresholds(), THRESHOLD_DEFAULTS);
  assert.deepEqual([THRESHOLD_DEFAULTS.vramMb, THRESHOLD_DEFAULTS.gpuPct, THRESHOLD_DEFAULTS.gpuPctAlone, THRESHOLD_DEFAULTS.cpuOn, THRESHOLD_DEFAULTS.ramOn], [500, 15, 30, false, false]);
  const t = resolveThresholds({ gpuPct: 500, vramMb: -5, cpuSeconds: Number.NaN, ramGb: 16.4, cpuOn: "yes" as unknown as boolean });
  assert.deepEqual([t.gpuPct, t.vramMb, t.cpuSeconds, t.ramGb, t.cpuOn], [100, 0, 60, 16, false]);
});

test("thresholds: the graphics numbers follow the settings", () => {
  const gpu = (vramMb: number, gpuPct: number) => ({ games: [], gpu: [{ name: "render.exe", vramMb, gpuPct }] });
  const strict = resolveThresholds({ vramMb: 2000, gpuPct: 50, gpuPctAlone: 80 });
  assert.deepEqual(heavyHits(gpu(1500, 90), {}, strict), [], "under the video memory limit");
  assert.deepEqual(heavyHits(gpu(2500, 40), {}, strict), [], "under the 3D limit");
  assert.deepEqual(heavyHits(gpu(2500, 60), {}, strict), ["render"]);
  assert.deepEqual(heavyHits(gpu(0, 70), {}, strict), [], "memory unknown: needs 80% alone");
  assert.deepEqual(heavyHits(gpu(0, 80), {}, strict), ["render"]);
});

test("thresholds: CPU needs the rule on, the percent and the seconds; RAM needs the rule on; allow-list and ignore still win", () => {
  const use = (cpuPct: number, cpuForS: number, ramMb: number, name = "sim.exe") => ({ games: [], usage: [{ name, cpuPct, cpuForS, ramMb }] });
  assert.deepEqual(heavyHits(use(99, 999, 99_999), {}), [], "both rules are off by default");
  const on = resolveThresholds({ cpuOn: true, ramOn: true, cpuPct: 40, cpuSeconds: 30, ramGb: 6 });
  assert.deepEqual(heavyHits(use(45, 30, 100), {}, on), ["sim"]);
  assert.deepEqual(heavyHits(use(45, 29, 100), {}, on), [], "not long enough");
  assert.deepEqual(heavyHits(use(39, 300, 100), {}, on), [], "under the percent");
  assert.deepEqual(heavyHits(use(1, 0, 6 * 1024), {}, on), ["sim"], "RAM alone");
  assert.deepEqual(heavyHits(use(1, 0, 6 * 1024 - 1), {}, on), []);
  assert.deepEqual(heavyHits(use(90, 300, 9000), { sim: "ignore" }, on), [], "the program list overrides");
  assert.deepEqual(heavyHits(use(90, 300, 9000, "chrome"), {}, on), [], "browsers never count");
  assert.deepEqual(heavyHits(use(90, 300, 9000, "chrome"), { chrome: "light" }, on), ["chrome"], "unless set to light");
});

test("why: each hit names the program, the rule and the number that tripped it", () => {
  const on = resolveThresholds({ cpuOn: true, ramOn: true, cpuPct: 40, cpuSeconds: 30, ramGb: 6 });
  const why = heavyReasons({
    games: ["Slay the Spire 2"],
    fullscreen: "Blender",
    gpu: [{ name: "render.exe", vramMb: 2100.4, gpuPct: 71.6 }, { name: "wddm.exe", vramMb: 0, gpuPct: 65 }],
    usage: [{ name: "sim.exe", cpuPct: 55.2, cpuForS: 61, ramMb: 100 }, { name: "big.exe", cpuPct: 1, cpuForS: 0, ramMb: 7168 }],
  }, {}, on);
  const by = Object.fromEntries(why.map((r) => [r.app, r]));
  assert.equal(by["Slay the Spire 2"]?.kind, "game");
  assert.equal(by["Blender"]?.kind, "fullscreen");
  assert.deepEqual(by["render"], { app: "render", kind: "gpu", value: 72, limit: 15, vramMb: 2100 });
  assert.deepEqual(by["wddm"], { app: "wddm", kind: "gpu", value: 65, limit: 30, vramMb: 0 });
  assert.deepEqual(by["sim"], { app: "sim", kind: "cpu", value: 55, limit: 40, seconds: 61 });
  assert.deepEqual(by["big"], { app: "big", kind: "ram", value: 7, limit: 6 });
});

test("the detector keeps the reasons while heavy and the status shows them; none when light", async () => {
  let now = 0;
  const d = new HeavyAppDetector(() => now);
  const snap: HeavySnapshot = { games: [], gpu: [{ name: "render.exe", vramMb: 900, gpuPct: 80 }] };
  d.feed(snap);
  const on = d.feed(snap);
  assert.equal(on.changed, "on");
  assert.deepEqual(on.why.map((r) => [r.app, r.kind, r.value]), [["render", "gpu", 80]]);
  d.feed(none);
  now += 120_000;
  const off = d.feed(none);
  assert.deepEqual([off.heavy, off.why], [false, []]);
  const lp = new LightProfile({ settings: () => ({ ...QUICK, thresholds: { gpuPct: 90 } }), now: () => now, look: async () => snap, actions: { unloadGpu: async () => [], reloadGpu: async () => undefined } });
  await lp.tick();
  assert.equal((await lp.tick()).on, false, "the saved limit of 90% is used by the controller");
  const lp2 = new LightProfile({ settings: () => QUICK, now: () => now, look: async () => snap, actions: { unloadGpu: async () => [], reloadGpu: async () => undefined } });
  await lp2.tick();
  assert.equal((await lp2.tick()).why[0]?.kind, "gpu");
});

test("settings: thresholds merge field by field, numbers are held to their range, junk is ignored", () => {
  const a = mergeLightSettings(QUICK, { thresholds: { gpuPct: 45, cpuOn: true, ramGb: 5000, vramMb: "x", bogus: 1 } });
  assert.deepEqual(a.thresholds, { gpuPct: 45, cpuOn: true, ramGb: 1024 });
  const b = mergeLightSettings(a, { thresholds: { cpuPct: 70, cpuOn: "no" } });
  assert.deepEqual(b.thresholds, { gpuPct: 45, cpuOn: true, ramGb: 1024, cpuPct: 70 }, "earlier fields stay");
  assert.equal(mergeLightSettings(QUICK, { thresholds: [1] }).thresholds, undefined);
  assert.equal(mergeLightSettings(QUICK, {}).thresholds, undefined, "old saved settings stay without the field");
});

test("program keys: folders and .exe go, on both kinds of path, and case does not matter", () => {
  assert.equal(programKey("C:\\Games\\Foo\\Foo.EXE"), "foo");
  assert.equal(programKey("/usr/bin/Blender"), "blender");
  assert.equal(programKey("  Some Game.exe  "), "some game");
  assert.equal(programKey(""), "");
});

test("graphics limits are strict: exactly at the limit is not heavy, one over is; alone uses its own limit", () => {
  const t = THRESHOLD_DEFAULTS;
  const gpu = (vramMb: number, gpuPct: number) => heavyHits({ games: [], gpu: [{ name: "x3d", vramMb, gpuPct }] }, {});
  assert.deepEqual(gpu(t.vramMb, t.gpuPct + 1), [], "memory exactly at the limit");
  assert.deepEqual(gpu(t.vramMb + 1, t.gpuPct), [], "use exactly at the limit");
  assert.deepEqual(gpu(t.vramMb + 1, t.gpuPct + 1), ["x3d"]);
  assert.deepEqual(gpu(0, t.gpuPctAlone - 1), [], "memory not reported, just under");
  assert.deepEqual(gpu(0, t.gpuPctAlone), ["x3d"], "memory not reported, exactly at the alone limit");
});

test("CPU and RAM limits include their boundary; a short burst or a small program does not count", () => {
  const t = resolveThresholds({ cpuOn: true, ramOn: true, cpuPct: 50, cpuSeconds: 60, ramGb: 8 });
  const one = (u: { cpuPct: number; cpuForS: number; ramMb: number }) => heavyReasons({ games: [], usage: [{ name: "job", ...u }] }, {}, t).map((r) => r.kind);
  assert.deepEqual(one({ cpuPct: 50, cpuForS: 60, ramMb: 0 }), ["cpu"]);
  assert.deepEqual(one({ cpuPct: 49, cpuForS: 600, ramMb: 0 }), []);
  assert.deepEqual(one({ cpuPct: 99, cpuForS: 59, ramMb: 0 }), []);
  assert.deepEqual(one({ cpuPct: 0, cpuForS: 0, ramMb: 8 * 1024 }), ["ram"]);
  assert.deepEqual(one({ cpuPct: 0, cpuForS: 0, ramMb: 8 * 1024 - 1 }), []);
});

test("one program is named once even when several rules catch it; ignore beats light", () => {
  const s: HeavySnapshot = { games: ["Foo.exe"], programs: ["foo"], fullscreen: "foo", gpu: [{ name: "FOO", vramMb: 4000, gpuPct: 90 }] };
  const r = heavyReasons(s, { foo: "light" });
  assert.equal(r.length, 1);
  assert.equal(r[0]!.kind, "game", "the first rule that catches it is the one shown");
  assert.equal(r[0]!.app, "Foo");
  assert.deepEqual(heavyReasons(s, { foo: "ignore" }), []);
});

test("Windows shell hosts never count as a game, full screen or on the graphics card (r-20261219-44)", () => {
  for (const name of ["ShellHost", "ShellHost.exe", "StartMenuExperienceHost", "Widgets"]) {
    assert.deepEqual(heavyReasons({ games: [], fullscreen: name }, {}), [], `${name} full screen`);
    assert.deepEqual(heavyReasons({ games: [], gpu: [{ name, gpuPct: 95, vramMb: 0 }] }, {}), [], `${name} gpu`);
  }
  assert.equal(heavyReasons({ games: [], fullscreen: "EldenRing" }, {}).length, 1);
});

test("GPU counters: broken lines and unknown processes do not break the reading", () => {
  const out = parseGpuCounters(["junk", "pid_5_x\tnot-a-number", "pid_6_x\t2097152"], ["pid_6_engtype_Compute\t80", "pid_6_engtype_3D\t10", "pid_6_engtype_3D\t5", "\t"], new Map());
  const six = out.find((p) => p.name === "pid 6")!;
  assert.deepEqual(six, { name: "pid 6", vramMb: 2, gpuPct: 15 }, "only 3D engines count, and they add up");
  assert.equal(out.find((p) => p.name === "pid 5")!.vramMb, 0, "a number that cannot be read counts as 0");
  assert.equal(out.length, 2, "lines without a process id are dropped");
});

test("a game at 27.6% 3D use with its memory known counts (MiniXS froze a game at the old 30% limit, 2026-12-10)", () => {
  const gpu = (vramMb: number, gpuPct: number) => ({ games: [], gpu: [{ name: "MiniXS.exe", vramMb, gpuPct }] });
  assert.deepEqual(heavyHits(gpu(4096, 27.6), {}), ["MiniXS"]);
  assert.deepEqual(heavyHits(gpu(4096, 5), {}), [], "idle: not a game");
});

test("a game by graphics use: models unload, local loads are refused even with the inbox switch off, one log line", async () => {
  const calls: string[] = [];
  const logs: string[] = [];
  const signal = new GameSignal(() => 0);
  const lp = new LightProfile({
    settings: () => ({ ...LIGHT_DEFAULTS, pauseInbox: false, reloadWhenDone: false }),
    now: () => 0,
    look: async () => ({ games: [], gpu: [{ name: "GTA6", vramMb: 9000, gpuPct: 85 }] }),
    signal,
    schedule: () => () => undefined,
    log: (l) => logs.push(l),
    actions: { unloadGpu: async () => (calls.push("unload"), ["chat model"]), reloadGpu: async () => undefined },
  });
  await lp.tick();
  await lp.tick();
  assert.deepEqual(calls, ["unload"]);
  assert.deepEqual([signal.active(), signal.blocksLocal()], [true, true]);
  assert.ok(logs.includes("game: GTA6 (gpu 85%, vram 9000 MB) → local models unloaded (chat model)"), logs.join("\n"));
  assert.equal(gameLogLine([{ app: "X", kind: "fullscreen" }], [], false), "game: X (fullscreen) → local models kept (unload is off)");
});
