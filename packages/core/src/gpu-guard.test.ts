import { test } from "node:test";
import assert from "node:assert/strict";
import { ProviderRegistry } from "@kesher/providers";
import { GpuGuard, GUARD_DEFAULTS, parseSmi, shouldCool, type GuardConfig } from "./gpu-guard.js";

// These tests are about the graphics card: the processor limits (on by default since 29.11) are off, so the test
// machine's own load or temperature can never hold a request and hang the file (CI timed out on it).
const NO_CPU: GuardConfig = { ...GUARD_DEFAULTS, maxCpuPercent: 0, maxCpuTemp: 0 };

const SMI = "0, NVIDIA GeForce RTX 3090, 71, 98, 20480, 24576, 310.52, 350.00\n1, NVIDIA GeForce RTX 4070, 55, 3, 900, 12282, [N/A], [N/A]\n";

test("parseSmi reads every card, and leaves out power a card does not report", () => {
  const cards = parseSmi(SMI);
  assert.equal(cards.length, 2);
  assert.deepEqual(cards[0], { index: 0, name: "NVIDIA GeForce RTX 3090", temp: 71, util: 98, memUsed: 20480 * 1024 ** 2, memTotal: 24576 * 1024 ** 2, power: 310.52, powerLimit: 350 });
  assert.equal(cards[1]!.power, undefined);
  assert.deepEqual(parseSmi("garbage\n"), []);
});

test("shouldCool starts at the limit and ends only under the resume temperature", () => {
  const at = (temp: number) => [{ index: 0, name: "x", temp, util: 0, memUsed: 0, memTotal: 1 }];
  const cfg = { maxTemp: 83, resumeTemp: 75 };
  assert.equal(shouldCool(at(82), cfg, false), false);
  assert.equal(shouldCool(at(83), cfg, false), true);
  assert.equal(shouldCool(at(78), cfg, true), true);
  assert.equal(shouldCool(at(74), cfg, true), false);
  assert.equal(shouldCool([], cfg, true), false);
});

test("hot card holds new work until it cools; pause holds it too", async () => {
  let temp = 90;
  const cfg: GuardConfig = { ...NO_CPU, unloadAfterMinutes: 0 };
  const notes: string[] = [];
  const guard = new GpuGuard(() => cfg, async () => `0, RTX, ${temp}, 50, 1000, 24000, 200, 350`, (t) => notes.push(t));
  await guard.check();
  assert.equal(guard.status().cooling, true);
  assert.match(notes[0]!, /90 °C/);

  let started = false;
  const p = guard.before("llamacpp").then(() => (started = true));
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(started, false);
  assert.equal(guard.status().waiting, 1);
  temp = 70;
  await guard.check();
  await p;
  assert.equal(started, true);
  assert.equal(guard.status().running, 1);
  guard.after();

  guard.setPaused(true);
  const ac = new AbortController();
  const waiting = guard.before("llamacpp", ac.signal);
  ac.abort();
  await assert.rejects(waiting, /Cancelled/);
  const later = guard.before("llamacpp");
  guard.setPaused(false);
  await later;
  guard.after();
  assert.equal(guard.status().running, 0);
});

test("an idle model is unloaded and comes back by itself on the next request", async () => {
  let loaded = true;
  let reloads = 0;
  const cfg: GuardConfig = { ...NO_CPU, unloadAfterMinutes: 1 };
  const guard = new GpuGuard(() => cfg, async () => { throw new Error("no nvidia-smi"); });
  guard.add({ name: "chat model", providers: ["llamacpp"], loaded: () => loaded, unload: async () => void (loaded = false), reload: async () => void ((loaded = true), reloads++), pids: () => [] });
  await guard.check();
  assert.equal(loaded, true, "used recently: stays");
  ago(guard, 2 * 60_000);
  await guard.check();
  assert.equal(loaded, false);
  assert.equal(guard.status().lastUnload?.what, "chat model");
  await guard.before("other");
  guard.after();
  assert.equal(reloads, 0, "another provider does not load it");
  await guard.before("llamacpp");
  guard.after();
  assert.equal(reloads, 1);
  assert.equal(loaded, true);
});

/** Moves every engine's last use `ms` into the past. */
function ago(guard: GpuGuard, ms: number): void {
  const used = (guard as unknown as { usedAt: Map<unknown, number> }).usedAt;
  for (const k of used.keys()) used.set(k, Date.now() - ms);
}

test("load on demand: each engine has its own idle time, 0 keeps it, and busy or running work is never unloaded", async () => {
  const cfg: GuardConfig = { ...NO_CPU, enabled: false, unloadAfterMinutes: 10 };
  const guard = new GpuGuard(() => cfg, async () => { throw new Error("no nvidia-smi"); });
  const state = { chat: true, embed: true, comfy: true, keep: true };
  let embedBusy = true;
  let embedLast = 0;
  guard.add({ name: "chat model", providers: ["llamacpp"], loaded: () => state.chat, unload: async () => void (state.chat = false), pids: () => [], idleMinutes: () => cfg.unloadAfterMinutes });
  guard.add({ name: "search by meaning", providers: ["llamacpp-embed"], loaded: () => state.embed, unload: async () => void (state.embed = false), pids: () => [], idleMinutes: () => 5, busy: () => embedBusy, lastUsed: () => embedLast });
  guard.add({ name: "ComfyUI", providers: ["comfyui"], loaded: () => state.comfy, unload: async () => void (state.comfy = false), pids: () => [], idleMinutes: () => 5 });
  guard.add({ name: "kept", providers: ["x"], loaded: () => state.keep, unload: async () => void (state.keep = false), pids: () => [], idleMinutes: () => 0 });
  ago(guard, 6 * 60_000);
  // A ComfyUI job runs: nothing is unloaded in the middle of work.
  await guard.before("comfyui");
  await guard.check();
  assert.deepEqual(state, { chat: true, embed: true, comfy: true, keep: true });
  guard.after("comfyui");
  await guard.check();
  assert.equal(state.comfy, true, "just used: stays");
  ago(guard, 6 * 60_000);
  // Six idle minutes (the guard's temperature switch off): ComfyUI goes, the busy embedder and the chat model (10) stay.
  await guard.check();
  assert.deepEqual(state, { chat: true, embed: true, comfy: false, keep: true });
  // The embedder used itself a moment ago: still stays once it is not busy.
  embedBusy = false;
  embedLast = Date.now();
  await guard.check();
  assert.equal(state.embed, true);
  embedLast = Date.now() - 6 * 60_000;
  await guard.check();
  assert.equal(state.embed, false);
  ago(guard, 11 * 60_000);
  await guard.check();
  assert.equal(state.chat, false);
  assert.equal(state.keep, true, "0 minutes = keep loaded");
});

test("the main model's idle timer slides: it starts at the end of each task, and queued tasks keep it only while they run", async (t) => {
  let now = 1_000_000;
  t.mock.method(Date, "now", () => now);
  const cfg: GuardConfig = { ...NO_CPU, enabled: false, unloadAfterMinutes: 5 };
  const guard = new GpuGuard(() => cfg, async () => { throw new Error("no nvidia-smi"); });
  let loaded = true;
  guard.add({ name: "chat model", providers: ["llamacpp"], loaded: () => loaded, unload: async () => void (loaded = false), pids: () => [] });
  const MIN = 60_000;
  // A local task (self-work) runs 20 minutes: never due while it runs.
  await guard.before("llamacpp");
  now += 20 * MIN;
  assert.deepEqual(guard.idleDue(now), []);
  // The next queued task starts as the first ends, and runs 10 more minutes.
  guard.after("llamacpp");
  await guard.before("llamacpp");
  now += 10 * MIN;
  assert.deepEqual(guard.idleDue(now), []);
  guard.after("llamacpp");
  // 4 minutes after the last task ended: kept; at 5 (from the end, not the start): due.
  now += 4 * MIN;
  assert.deepEqual(guard.idleDue(now), []);
  now += 1 * MIN + 1;
  assert.deepEqual(guard.idleDue(now).map((i) => i.name), ["chat model"]);
  // Any other use (a chat, an embedding) slides it again.
  guard.touch("llamacpp");
  assert.deepEqual(guard.idleDue(now + 4 * MIN), []);
});

test("the registry sends only local providers' work through the gate", async () => {
  const registry = new ProviderRegistry();
  const calls: string[] = [];
  const make = (location: "local" | "cloud") => ({
    type: location,
    displayName: location,
    categories: ["chat" as const],
    create: (c: { id: string }) => ({
      id: c.id,
      name: c.id,
      location,
      checkHealth: async () => true,
      listModels: async () => [],
      async *chat() {
        calls.push(`chat ${c.id}`);
        yield { type: "done" as const };
      },
      generateImage: async () => (calls.push(`image ${c.id}`), []),
    }),
  });
  registry.registerFactory(make("local") as never);
  registry.registerFactory(make("cloud") as never);
  registry.add({ id: "here", type: "local", name: "here" } as never);
  registry.add({ id: "away", type: "cloud", name: "away" } as never);
  registry.setGate({ before: async (id) => void calls.push(`before ${id}`), after: () => void calls.push("after") });
  for await (const _ of registry.get("here")!.chat!({} as never)) void _;
  await registry.get("here")!.generateImage!({} as never);
  for await (const _ of registry.get("away")!.chat!({} as never)) void _;
  assert.deepEqual(calls, ["before here", "chat here", "after", "before here", "image here", "after", "chat away"]);
});

test("memory, processor and processor temperature limits hold new work, with room before going on", async () => {
  const { systemHold } = await import("./gpu-guard.js");
  const GB = 1024 ** 3;
  const cfg = { maxRamPercent: 90, maxCpuPercent: 0, maxCpuTemp: 85 };
  assert.equal(systemHold({ ramUsed: 8 * GB, ramTotal: 16 * GB, cpu: 99 }, cfg), undefined, "processor limit off");
  assert.match(systemHold({ ramUsed: 15 * GB, ramTotal: 16 * GB, cpu: 10 }, cfg) ?? "", /memory \(RAM\) is 94%/);
  assert.match(systemHold({ ramUsed: 14.1 * GB, ramTotal: 16 * GB, cpu: 10 }, cfg, "was") ?? "", /memory/, "goes on only 5 points lower");
  assert.match(systemHold({ ramUsed: 4 * GB, ramTotal: 16 * GB, cpu: 10, cpuTemp: 88 }, cfg) ?? "", /88 °C/);
  assert.equal(systemHold({ ramUsed: 4 * GB, ramTotal: 16 * GB, cpu: 10, cpuTemp: 77 }, cfg, "was"), undefined);
  let mem = { used: 15.5 * GB, total: 16 * GB };
  const notes: string[] = [];
  const g = new GpuGuard(() => ({ ...NO_CPU, maxRamPercent: 90 }), async () => { throw new Error("no card"); }, (t) => notes.push(t), async () => undefined, () => mem);
  await g.check();
  assert.match(g.status().systemHold ?? "", /memory/);
  assert.match(g.status().systemHoldHe ?? "", /^הזיכרון \(RAM\) תפוס ב-97%/, "the reason comes in Hebrew too");
  const started = g.before("local");
  let ran = false;
  void started.then(() => (ran = true));
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(ran, false, "waits while memory is short");
  mem = { used: 6 * GB, total: 16 * GB };
  await g.check();
  await started;
  g.after();
  assert.equal(ran, true);
  assert.match(notes.join("\n"), /New local work waits: memory/);
});

test("othersBusy: the card working hard with none of our work running means another program uses it", async () => {
  let util = 90;
  const g = new GpuGuard(() => ({ ...NO_CPU }), async () => `0, RTX, 60, ${util}, 1000, 24000, 200, 350`);
  await g.check();
  assert.equal(g.othersBusy(), true);
  util = 10;
  await g.check();
  assert.equal(g.othersBusy(), false);
});

test("load on demand: work that starts while an earlier engine unloads keeps the next one loaded (scan 171)", async () => {
  const cfg: GuardConfig = { ...NO_CPU, enabled: false };
  const guard = new GpuGuard(() => cfg, async () => { throw new Error("no nvidia-smi"); });
  const state = { comfy: true, embed: true };
  let embedBusy = false;
  // ComfyUI's unload is slow; a search starts meanwhile (the embedder turns busy).
  guard.add({ name: "ComfyUI", providers: ["comfyui"], loaded: () => state.comfy, unload: async () => { embedBusy = true; state.comfy = false; }, pids: () => [], idleMinutes: () => 5 });
  guard.add({ name: "search by meaning", providers: ["llamacpp-embed"], loaded: () => state.embed, unload: async () => void (state.embed = false), pids: () => [], idleMinutes: () => 5, busy: () => embedBusy });
  ago(guard, 6 * 60_000);
  await guard.check();
  assert.deepEqual(state, { comfy: false, embed: true });
});

test("processor stages: slow down before stopping, with the resume margins; no reading, no temperature rule", async () => {
  const { cpuStage, CPU_SAFE, GUARD_DEFAULTS: D } = await import("./gpu-guard.js");
  assert.deepEqual([D.maxCpuPercent, D.maxCpuTemp, D.resumeCpuTemp], [85, 90, 80], "the safe defaults");
  const cfg = { ...CPU_SAFE };
  const at = (cpu: number, cpuTemp?: number) => ({ ramUsed: 0, ramTotal: 1, cpu, ...(cpuTemp !== undefined ? { cpuTemp } : {}) });
  assert.equal(cpuStage(at(50, 60), cfg), "ok");
  assert.equal(cpuStage(at(76), cfg), "slow", "10 points under the busy limit");
  assert.equal(cpuStage(at(30, 86), cfg), "slow", "5 °C under the temperature limit");
  assert.equal(cpuStage(at(86), cfg), "hold");
  assert.equal(cpuStage(at(30, 90), cfg), "hold");
  // Back down: hold stays until 80 °C (resume), then it is clear; the busy percent leaves hold 15 points under.
  assert.equal(cpuStage(at(30, 82), cfg, "hold"), "hold");
  assert.equal(cpuStage(at(30, 79), cfg, "hold"), "ok");
  assert.equal(cpuStage(at(72), cfg, "hold"), "hold");
  assert.equal(cpuStage(at(69), cfg, "hold"), "slow");
  assert.equal(cpuStage(at(66), cfg, "slow"), "slow", "slow leaves 20 points under the limit");
  assert.equal(cpuStage(at(64), cfg, "slow"), "ok");
  // No temperature reading: that rule does nothing (only the percent counts); a limit of 0 is off.
  assert.equal(cpuStage(at(10), cfg), "ok");
  assert.equal(cpuStage(at(99, 99), { maxCpuPercent: 0, maxCpuTemp: 0 }), "ok");
  // The resume value also moves the old hold's way back.
  const { systemHold } = await import("./gpu-guard.js");
  const r = { ramUsed: 0, ramTotal: 1, cpu: 10, cpuTemp: 84 };
  assert.match(systemHold(r, { maxRamPercent: 0, maxCpuPercent: 0, maxCpuTemp: 90, resumeCpuTemp: 80 }, "was") ?? "", /84 °C/);
  assert.equal(systemHold({ ...r, cpuTemp: 79 }, { maxRamPercent: 0, maxCpuPercent: 0, maxCpuTemp: 90, resumeCpuTemp: 80 }, "was"), undefined);
});

test("the guard tells the processor stage at every check, and a cheap reader is asked at every check", async () => {
  const stages: string[] = [];
  let temp = 70;
  let asked = 0;
  const reader = Object.assign(async () => (asked++, temp), { cheap: true });
  const g = new GpuGuard(() => ({ ...GUARD_DEFAULTS, maxCpuPercent: 0 }), async () => { throw new Error("no card"); }, () => undefined, reader, () => ({ used: 0, total: 1 }));
  g.onCpuStage = (s) => void stages.push(s);
  await g.check();
  temp = 87;
  await g.check();
  temp = 91;
  await g.check();
  assert.deepEqual(stages, ["ok", "slow", "hold"]);
  assert.equal(g.status().cpuStage, "hold");
  assert.equal(asked, 3, "a local request every time, not every 15 s");
  assert.match(g.status().systemHold ?? "", /91 °C/);
});

test("game hold: a local start is refused with a short message, the CPU chat model and waiting cloud-free work go on after", async () => {
  const g = new GpuGuard(() => ({ ...GUARD_DEFAULTS, maxCpuPercent: 0 }), async () => { throw new Error("no card"); }, () => undefined, async () => undefined, () => ({ used: 0, total: 1 }));
  g.gameExempt = (id) => id === "llamacpp-cpu";
  g.holdForGame(true, ["GTA5"]);
  await assert.rejects(g.before("llamacpp"), (e: Error & { code?: string }) => e.code === "game" && /A game is running \(GTA5\).*Cloud models still work/.test(e.message));
  await g.before("llamacpp-cpu");
  g.after("llamacpp-cpu");
  // Work already waiting (the card was too hot) is refused when the game starts, not left waiting.
  g.holdForGame(false);
  g.setPaused(true);
  const waiting = g.before("comfyui");
  await new Promise((r) => setTimeout(r, 10));
  g.holdForGame(true, ["GTA5"]);
  g.setPaused(false);
  await assert.rejects(waiting, (e: Error & { code?: string }) => e.code === "game");
  g.holdForGame(false);
  await g.before("llamacpp");
  g.after();
  assert.equal(g.status().running, 0);
});

test("linuxHwmonCpuTemp: k10temp Tctl first, coretemp package next, nothing when no processor driver", async () => {
  const { mkdtemp, mkdir, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { linuxHwmonCpuTemp } = await import("./gpu-guard.js");
  const root = await mkdtemp(join(tmpdir(), "hwmon-"));
  const put = async (d: string, files: Record<string, string>) => {
    await mkdir(join(root, d), { recursive: true });
    for (const [f, v] of Object.entries(files)) await writeFile(join(root, d, f), v);
  };
  await put("hwmon0", { name: "nvme\n", temp1_input: "41000\n" });
  assert.equal(await linuxHwmonCpuTemp(root), undefined, "a disk sensor is not the processor");
  await put("hwmon1", { name: "coretemp\n", temp1_input: "55000\n", temp1_label: "Core 0\n", temp2_input: "61000\n", temp2_label: "Package id 0\n" });
  assert.equal(await linuxHwmonCpuTemp(root), 61);
  await put("hwmon2", { name: "k10temp\n", temp1_input: "67500\n", temp1_label: "Tctl\n", temp3_input: "50000\n", temp3_label: "Tccd1\n" });
  assert.equal(await linuxHwmonCpuTemp(root), 68, "AMD Tctl wins");
});

test("unload hours: inside them an idle engine is due after a minute; outside or off, only its usual time; nothing is ever loaded", async (t) => {
  let now = new Date(2026, 11, 7, 2, 0, 0).getTime(); // 02:00, inside a nightly window
  t.mock.method(Date, "now", () => now);
  const night = { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "08:00" }] };
  const cfg: GuardConfig = { ...NO_CPU, enabled: false, unloadAfterMinutes: 30 };
  const guard = new GpuGuard(() => cfg, async () => { throw new Error("no nvidia-smi"); });
  let loads = 0;
  guard.add({ name: "chat model", providers: ["llamacpp"], loaded: () => true, unload: async () => undefined, reload: async () => void loads++, pids: () => [] });
  guard.touch("llamacpp");
  now += 2 * 60_000;
  assert.deepEqual(guard.idleDue(now), [], "off: the usual 30 minutes");
  cfg.unloadHours = night;
  assert.deepEqual(guard.idleDue(now).map((i) => i.name), ["chat model"]);
  now = new Date(2026, 11, 7, 12, 0, 0).getTime();
  guard.touch("llamacpp");
  now += 2 * 60_000;
  assert.deepEqual(guard.idleDue(now), [], "outside the hours");
  assert.equal(loads, 0);
});

test("unload hours: an engine with ownIdleAtNight keeps its own idle minutes at night (the quick-answer model mid-game)", (t) => {
  let now = new Date(2026, 11, 7, 2, 0, 0).getTime();
  t.mock.method(Date, "now", () => now);
  const night = { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "08:00" }] };
  const guard = new GpuGuard(() => ({ ...NO_CPU, enabled: false, unloadAfterMinutes: 30, unloadHours: night }), async () => { throw new Error("no nvidia-smi"); });
  guard.add({ name: "quick-answer model", providers: ["llamacpp-beside"], loaded: () => true, unload: async () => undefined, idleMinutes: () => 30, ownIdleAtNight: true, pids: () => [] });
  guard.touch("llamacpp-beside");
  now += 5 * 60_000;
  assert.deepEqual(guard.idleDue(now), [], "5 minutes between turns at night: still loaded");
  now += 26 * 60_000;
  assert.deepEqual(guard.idleDue(now).map((i) => i.name), ["quick-answer model"]);
});
