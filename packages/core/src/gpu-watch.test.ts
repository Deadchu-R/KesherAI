import assert from "node:assert/strict";
import { test } from "node:test";
import { GpuReader, parsePmon, parseTypeperfGpu } from "./gpu-watch.js";
import { HeavyAppDetector, heavyReasons } from "./heavy-app.js";

const PMON = `# gpu         pid   type     sm    mem    enc    dec    jpg    ofa     fb   ccpm    command
# Idx           #    C/G      %      %      %      %      %      %     MB     MB    name
    0       4321     G     62     30      -      -      -      -   2048      0    game.exe
    0       1234   C+G      -      -      -      -      -      -    120      0    dwm.exe
    0       999      C     10      5      -      -      -      -   9000      0    llama-server.exe
`;

test("parsePmon: G and C rows, dashes are 0", () => {
  const rows = parsePmon(PMON);
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], { pid: 4321, type: "G", smPct: 62, fbMb: 2048, command: "game.exe" });
  assert.deepEqual(rows[1], { pid: 1234, type: "C+G", smPct: 0, fbMb: 120, command: "dwm.exe" });
});

test("parsePmon: no processes, junk and empty output", () => {
  assert.deepEqual(parsePmon("# gpu pid type sm mem enc dec command\n# Idx # C/G % % % % name\n"), []);
  assert.deepEqual(parsePmon(""), []);
  assert.deepEqual(parsePmon("NVIDIA-SMI has failed"), []);
});

test("parsePmon: older header without the fb column", () => {
  assert.equal(parsePmon("# gpu pid type sm mem enc dec command\n 0 7 G 5 1 - - a.exe\n")[0]?.fbMb, 0);
});

const smiFrom = (map: Record<string, string | Error>, calls: string[][] = []) => async (args: string[]) => {
  calls.push(args);
  const v = map[args[0] === "pmon" ? "pmon" : args[0]!.includes("compute") ? "compute" : "util"];
  if (v instanceof Error || v === undefined) throw v ?? new Error("none");
  return v;
};

test("reader: pmon rows, own engine ignored, names from the process list", async () => {
  const r = new GpuReader({ smi: smiFrom({ pmon: PMON }), ownPids: () => [999], names: () => new Map([[4321, "TheGame"]]) });
  const out = await r.read();
  assert.deepEqual(out.map((p) => p.name), ["TheGame", "dwm"]);
  assert.equal(out[0]?.vramMb, 2048);
});

test("reader: falls back to the compute list, total use goes to the biggest holder", async () => {
  const r = new GpuReader({ smi: smiFrom({ pmon: new Error("x"), compute: "4321, C:\\Games\\game.exe, 2048\n55, python.exe, 600\n", util: "71\n" }) });
  const out = await r.read();
  assert.deepEqual(out, [{ name: "game", vramMb: 2048, gpuPct: 71 }, { name: "python", vramMb: 600, gpuPct: 0 }]);
});

test("reader: nvidia-smi missing is detected once, no more spawns", async () => {
  const calls: string[][] = [];
  const gone = Object.assign(new Error("spawn"), { code: "ENOENT" });
  let t = 0;
  const r = new GpuReader({ smi: smiFrom({ pmon: gone }, calls), now: () => (t += 20_000) });
  assert.deepEqual(await r.read(), []);
  assert.deepEqual(await r.read(), []);
  assert.equal(calls.length, 1);
});

test("reader: at most one look every 10 s", async () => {
  const calls: string[][] = [];
  let t = 0;
  const r = new GpuReader({ smi: smiFrom({ pmon: PMON }, calls), now: () => t });
  await r.read();
  t = 5000;
  await r.read();
  assert.equal(calls.length, 1);
  t = 10_000;
  await r.read();
  assert.equal(calls.length, 2);
});

test("reader: idle and calm, nvidia-smi is asked once a minute; a heavy last look keeps the 10 s", async () => {
  const calls: string[][] = [];
  let t = 0;
  let calm = true;
  const r = new GpuReader({ smi: smiFrom({ pmon: PMON }, calls), now: () => t });
  const idle = { calm: () => calm };
  await r.read(idle);
  t = 50_000;
  assert.ok((await r.read(idle)).length, "the last list is served");
  assert.equal(calls.length, 1);
  t = 60_000;
  await r.read(idle);
  assert.equal(calls.length, 2);
  calm = false;
  t = 70_000;
  await r.read(idle);
  assert.equal(calls.length, 3);
  calm = true;
  t = 80_000;
  await r.read();
  assert.equal(calls.length, 4, "with something loaded the 10 s holds");
});

test("detector fed by the reader: a busy 3D process makes it heavy after two looks", async () => {
  let t = 0;
  const r = new GpuReader({ smi: smiFrom({ pmon: PMON }), ownPids: () => [999], now: () => t });
  const d = new HeavyAppDetector(() => t);
  let state = d.feed({ games: [], gpu: await r.read() });
  t = 10_000;
  state = d.feed({ games: [], gpu: await r.read() });
  assert.equal(state.heavy, true);
  assert.deepEqual(state.apps, ["game"]);
});

// typeperf CSV as Windows prints it: GTA6 (pid 700), llama-server (900, KesherAI's own), chrome (800), ComfyUI python (950).
const TYPEPERF = [
  '"(PDH-CSV 4.0)","\\\\PC\\GPU Process Memory(pid_700_luid_0x0_phys_0)\\Dedicated Usage","\\\\PC\\GPU Process Memory(pid_900_luid_0x0_phys_0)\\Dedicated Usage","\\\\PC\\GPU Process Memory(pid_800_luid_0x0_phys_0)\\Dedicated Usage","\\\\PC\\GPU Process Memory(pid_950_luid_0x0_phys_0)\\Dedicated Usage","\\\\PC\\GPU Engine(pid_700_luid_0x0_phys_0_eng_0_engtype_3D)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_900_luid_0x0_phys_0_eng_0_engtype_3D)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_800_luid_0x0_phys_0_eng_0_engtype_3D)\\Utilization Percentage","\\\\PC\\GPU Engine(pid_950_luid_0x0_phys_0_eng_0_engtype_3D)\\Utilization Percentage"',
  '"12/12/2026 02:40:00.000","0","0","0","0","0","0","0","0"',
  `"12/12/2026 02:40:01.000","${9000 * 1024 ** 2}","${7000 * 1024 ** 2}","${800 * 1024 ** 2}","${4000 * 1024 ** 2}","85","95","40","60"`,
].join("\r\n");
const NAMES = new Map([[700, "GTA6"], [900, "llama-server"], [800, "chrome"], [950, "python"]]);

test("parseTypeperfGpu: the last sample per process; own pids left out", () => {
  const list = parseTypeperfGpu(TYPEPERF, NAMES, new Set([900]));
  assert.deepEqual(list.map((g) => [g.name, Math.round(g.vramMb), g.gpuPct]), [["GTA6", 9000, 85], ["chrome", 800, 40], ["python", 4000, 60]]);
  assert.deepEqual(parseTypeperfGpu("junk", NAMES), []);
});

test("resource rule: a heavy game outside any store folder counts; KesherAI's engines, ComfyUI and browsers do not", () => {
  const gpu = parseTypeperfGpu(TYPEPERF, new Map([...NAMES, [900, "llama-server"]]));
  assert.deepEqual(heavyReasons({ games: [], gpu }, {}).map((r) => [r.app, r.kind, r.vramMb]), [["GTA6", "gpu", 9000]]);
  assert.deepEqual(heavyReasons({ games: [], gpu: [{ name: "KesherAI", vramMb: 3000, gpuPct: 90 }, { name: "ollama", vramMb: 8000, gpuPct: 99 }] }, {}), []);
});

test("GpuReader: a pmon of dashes (Windows WDDM) falls back to Windows' counters", async () => {
  const dashes = "# gpu pid type sm mem enc dec fb command\n# Idx # C/G % % % % MB name\n 0 700 G - - - - - GTA6.exe\n";
  const r = new GpuReader({ smi: smiFrom({ pmon: dashes }), counters: async () => TYPEPERF, ownPids: () => [900, 950], names: () => NAMES });
  assert.deepEqual((await r.read()).map((g) => g.name), ["GTA6", "chrome"]);
  const noCard = new GpuReader({ smi: smiFrom({ pmon: Object.assign(new Error("x"), { code: "ENOENT" }) }), counters: async () => TYPEPERF, ownPids: () => [900], names: () => NAMES });
  assert.ok((await noCard.read()).some((g) => g.name === "GTA6"), "no nvidia-smi (AMD/Intel): the counters still see it");
});

test("resource rule: one short spike is not a game, a sustained one is", () => {
  const d = new HeavyAppDetector(() => 0);
  const heavy = { games: [], gpu: [{ name: "GTA6", vramMb: 9000, gpuPct: 85 }] };
  assert.equal(d.feed(heavy).heavy, false, "one look");
  assert.equal(d.feed({ games: [] }).heavy, false, "gone at the next look");
  d.feed(heavy);
  assert.equal(d.feed(heavy).heavy, true, "two looks in a row (~20 s)");
});
