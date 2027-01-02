/**
 * Golden cases for the Rust port of game_watch (R213): the game watch's caches, the Godot addon text and the
 * `.kesher3d` size limit. With KESHER_GOLDEN_WRITE=1 the fixture is written first; always it is compared.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import { GODOT_ADDON } from "./godot-addon.js";
import { GameWatch } from "./game-watch.js";
import { KESHER3D_MAX_UNZIPPED } from "./kesher3d-file.js";

type Prog = { name: string; pid?: number; cpuSec?: number; ramMb?: number };
type Step = { now: number; programs: Prog[] | null };

/** Runs the steps against a watch with fakes; no program has a path, so no game ever matches. */
async function watch(games: Array<{ name: string; folder: string }> | null, steps: Step[]): Promise<unknown[]> {
  let now = 0;
  let reads = 0;
  let scans = 0;
  let cur: Prog[] | null = [];
  const w = new GameWatch({
    now: () => now,
    games: async () => {
      scans++;
      if (games === null) throw new Error("no games");
      return games;
    },
    programs: async () => {
      reads++;
      if (cur === null) throw new Error("no programs");
      return cur as never;
    },
  });
  const out: unknown[] = [];
  for (const s of steps) {
    now = s.now;
    cur = s.programs;
    const running = await w.running();
    out.push({ running, reads, scans, installed: w.installedCount(), names: w.programNames(), pids: [...w.programPids()], sample: w.programSample() });
  }
  return out;
}

const GAMES = [{ name: "Slay the Spire 2", folder: "/games/SlayTheSpire2" }, { name: "Hades", folder: "/games/Hades" }];
const PROGS: Prog[] = [{ name: "SlayTheSpire2.exe", pid: 41 }, { name: "firefox", pid: 0, cpuSec: 1.5, ramMb: 300 }, { name: "משחק.exe", pid: 7, cpuSec: 12, ramMb: 80 }, { name: "x" }];

const inputs: Array<{ games: Array<{ name: string; folder: string }> | null; steps: Step[] }> = [
  { games: GAMES, steps: [{ now: 1_000_000, programs: PROGS }, { now: 1_010_000, programs: [] }, { now: 1_030_001, programs: [] }, { now: 1_630_002, programs: PROGS }] },
  { games: GAMES, steps: [{ now: 5, programs: PROGS }, { now: 30_000, programs: [] }, { now: 30_001, programs: [{ name: "a", pid: 1 }] }] },
  { games: null, steps: [{ now: 700_000, programs: PROGS }, { now: 700_001, programs: PROGS }] },
  { games: [], steps: [{ now: 700_000, programs: null }, { now: 800_000, programs: [{ name: "ok", pid: 3 }] }] },
  { games: [{ name: "משחק", folder: "" }], steps: [{ now: 900_000, programs: [] }] },
  { games: [], steps: [] },
];

test("game watch, godot addon and kesher3d limit: Rust gives the same results", async () => {
  const cases: unknown[] = [];
  for (const i of inputs) cases.push({ in: { kind: "watch", games: i.games, steps: i.steps }, out: await watch(i.games, i.steps) });
  // The addon files are long: the fixture keeps each file's byte length and FNV-1a hash, not its text.
  const digest = (text: string) => {
    const bytes = Buffer.from(text, "utf8");
    let hash = 0x811c9dc5;
    for (const b of bytes) hash = Math.imul(hash ^ b, 0x01000193) >>> 0;
    return `${bytes.length}:${hash}`;
  };
  const addon = [{ in: { kind: "addon" }, out: Object.fromEntries(Object.entries(GODOT_ADDON).map(([name, body]) => [name, digest(body)])) }];
  cases.push({ in: { kind: "max_unzipped" }, out: KESHER3D_MAX_UNZIPPED });
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("game_watch_addon", addon);
  // `game_watch.jsonl` also holds the addon's text from before it sent the editors' token; it is not compared.
  const back = readGolden("game_watch").filter((c) => (c as { in: { kind: string } }).in.kind !== "addon");
  assert.equal(JSON.stringify(readGolden("game_watch_addon")), JSON.stringify(addon));
  assert.equal(back.length, cases.length);
  for (let n = 0; n < cases.length; n++) assert.equal(JSON.stringify(back[n]), JSON.stringify(cases[n]));
});
