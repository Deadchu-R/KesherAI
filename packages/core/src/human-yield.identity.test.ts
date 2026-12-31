/** Golden cases for the Rust port of human-yield.ts, play-standby.ts and priority-hold.ts (apps/kesherd human_yield.rs). */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  ACTING_MS,
  AGENT_ECHO_MS,
  ESC_ECHO_MS,
  ESC_PASS_LEAD_MS,
  HUMAN_MOVE_PX,
  HUMAN_YIELD_REASON,
  HumanInputWatch,
  RESUME_QUIET_MS,
  hasEsc,
} from "./human-yield.js";
import { PlayStandby } from "./play-standby.js";
import { PriorityHold } from "./priority-hold.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
type Json = Record<string, any>;

const combos = ["Escape", "esc", "ctrl+esc", "Ctrl+Escape", "ESC", " esc ", "ctrl + esc", "alt-esc", "escape+a", "a+escape", "escaped", "desc", "resc", "", "Enter", "ctrl+shift+Esc", "אסק", "esc ", "﻿esc", "esc esc"];

const watchScripts: Array<{ name: string; ops: Json[] }> = [
  { name: "never-acted", ops: [{ t: 1000, op: "active", s: { cursor: [500, 500], idleMs: 0, at: 1000 } }] },
  { name: "move-away", ops: [{ t: 1000, op: "moved", x: 100, y: 100 }, { t: 2000, op: "acting" }, { t: 2000, op: "active", s: { cursor: [200, 100], at: 2000 } }, { t: 2100, op: "active", s: { cursor: [200, 100], at: 2100 } }] },
  { name: "move-near", ops: [{ t: 1000, op: "moved", x: 100, y: 100 }, { t: 1500, op: "active", s: { cursor: [112, 88], at: 1500 } }, { t: 1600, op: "active", s: { cursor: [113, 100], at: 1600 } }] },
  { name: "typed-after", ops: [{ t: 1000, op: "keys" }, { t: 3000, op: "active", s: { idleMs: 500, at: 3000 } }] },
  { name: "typed-echo", ops: [{ t: 1000, op: "keys" }, { t: 1400, op: "active", s: { idleMs: 0, at: 1400 } }, { t: 1500, op: "active", s: { idleMs: 0, at: 1500 } }, { t: 1501, op: "active", s: { idleMs: 0, at: 1501 } }] },
  { name: "idle-bad", ops: [{ t: 1000, op: "keys" }, { t: 5000, op: "active", s: { idleMs: -5, at: 5000 } }, { t: 5000, op: "active", s: { idleMs: "x", at: 5000 } }, { t: 5000, op: "active", s: { at: 5000 } }] },
  { name: "old-run", ops: [{ t: 1000, op: "keys" }, { t: 60999, op: "acting" }, { t: 61000, op: "acting" }, { t: 70000, op: "active", s: { idleMs: 0, at: 70000 } }] },
  { name: "resume-quiet", ops: [{ t: 1000, op: "moved", x: 0, y: 0 }, { t: 5000, op: "resume" }, { t: 6000, op: "active", s: { cursor: [900, 900], idleMs: 0, at: 6000 } }, { t: 8000, op: "active", s: { cursor: [900, 900], idleMs: 0, at: 8000 } }, { t: 8000, op: "active", s: { idleMs: 0, at: 8500 } }, { t: 9000, op: "active", s: { idleMs: 0, at: 9000 } }] },
  { name: "esc-pass", ops: [{ t: 0, op: "escPass" }, { t: 100, op: "escComing" }, { t: 100, op: "escPass" }, { t: 1599, op: "escPass" }, { t: 1600, op: "escPass" }] },
  { name: "esc-at-zero", ops: [{ t: 0, op: "escComing" }, { t: 10, op: "escPass" }] },
  { name: "no-cursor", ops: [{ t: 1000, op: "moved", x: 5, y: 5 }, { t: 1100, op: "active", s: { at: 1100 } }, { t: 1100, op: "active", s: { cursor: [50, 50], at: 1100 } }] },
];

function runWatch(ops: Json[]): unknown[] {
  let clock = 0;
  const w = new HumanInputWatch(() => clock);
  return ops.map((o) => {
    clock = o.t;
    switch (o.op) {
      case "moved": w.agentMoved(o.x, o.y); return null;
      case "keys": w.agentKeys(); return null;
      case "escComing": w.escComing(); return null;
      case "resume": w.resume(); return null;
      case "escPass": return w.escPass();
      case "acting": return w.acting();
      default: return w.humanActive(o.s);
    }
  });
}

const standbyScripts: Array<{ name: string; enabled?: boolean; running?: number; freed: string[]; ops: Json[] }> = [
  { name: "play-and-back", freed: ["llama", "comfy"], ops: [{ op: "setPlay", editor: "unity", on: true }, { op: "status" }, { op: "setPlay", editor: "unity", on: false }, { op: "status" }] },
  { name: "two-editors", freed: ["llama"], ops: [{ op: "setPlay", editor: "unity", on: true }, { op: "setPlay", editor: "unreal", on: true }, { op: "isPlaying", editor: "unreal" }, { op: "setPlay", editor: "unity", on: false }, { op: "status" }, { op: "setPlay", editor: "unreal", on: false }, { op: "status" }] },
  { name: "mid-answer", running: 1, freed: ["llama"], ops: [{ op: "setPlay", editor: "unity", on: true }, { op: "status" }, { op: "running", n: 0 }, { op: "poke" }, { op: "status" }, { op: "setPlay", editor: "unity", on: false }, { op: "status" }] },
  { name: "disabled", enabled: false, freed: ["llama"], ops: [{ op: "setPlay", editor: "unity", on: true }, { op: "status" }, { op: "enable", v: true }, { op: "poke" }, { op: "status" }, { op: "enable", v: false }, { op: "poke" }, { op: "status" }] },
  { name: "nothing-loaded", freed: [], ops: [{ op: "setPlay", editor: "unreal", on: true }, { op: "status" }, { op: "setPlay", editor: "unreal", on: false }] },
  { name: "idle", freed: ["llama"], ops: [{ op: "status" }, { op: "poke" }, { op: "setPlay", editor: "unity", on: false }, { op: "isPlaying", editor: "unity" }] },
  { name: "reload-fails", freed: ["llama"], ops: [{ op: "setPlay", editor: "unity", on: true }, { op: "failReload" }, { op: "setPlay", editor: "unity", on: false }, { op: "status" }] },
];

async function runStandby(s: (typeof standbyScripts)[number]): Promise<Json> {
  const log: string[] = [];
  let enabled = s.enabled ?? true;
  let running = s.running ?? 0;
  let failReload = false;
  const target = {
    runningCount: () => running,
    holdForPlay: (on: boolean) => void log.push(`hold ${on}`),
    unloadLoaded: async () => (log.push("unload"), [...s.freed]),
    reloadNamed: async (names: string[]) => {
      log.push(`reload ${names.join(",")}`);
      if (failReload) throw new Error("reload failed");
    },
  };
  const p = new PlayStandby(target, () => enabled, (t) => void log.push(`notify ${t}`));
  const out: unknown[] = [];
  for (const o of s.ops) {
    switch (o.op) {
      case "setPlay": await p.setPlay(o.editor, o.on); out.push(null); break;
      case "poke": await p.poke(); out.push(null); break;
      case "isPlaying": out.push(p.isPlaying(o.editor)); break;
      case "status": out.push(p.status() ?? null); break;
      case "enable": enabled = o.v; out.push(null); break;
      case "running": running = o.n; out.push(null); break;
      case "failReload": failReload = true; out.push(null); break;
    }
  }
  return { out, log };
}

const holdScripts: Array<{ name: string; prio: Record<string, number>; failGet?: number[]; failSet?: number[]; ops: Json[] }> = [
  { name: "lower-restore", prio: { "10": 0, "11": -5, "12": 10, "13": 19 }, ops: [{ op: "lower", pids: [10, 11, 12, 13] }, { op: "size" }, { op: "lower", pids: [10, 11, 12, 13] }, { op: "restore" }, { op: "size" }, { op: "restore" }] },
  { name: "duplicates", prio: { "1": 0, "2": 0 }, ops: [{ op: "lower", pids: [1, 1, 2, 1] }, { op: "lower", pids: [3, 2] }, { op: "restore" }] },
  { name: "ended", prio: { "5": 0, "6": 0, "7": 0 }, failGet: [6], failSet: [7], ops: [{ op: "lower", pids: [5, 6, 7] }, { op: "size" }, { op: "restore" }] },
  { name: "empty", prio: {}, ops: [{ op: "lower", pids: [] }, { op: "restore" }, { op: "size" }] },
  { name: "late-model", prio: { "1": 0, "2": 0 }, ops: [{ op: "lower", pids: [1] }, { op: "lower", pids: [1, 2] }, { op: "size" }, { op: "restore" }] },
];

function runHold(s: (typeof holdScripts)[number]): Json {
  const prio = new Map(Object.entries(s.prio).map(([k, v]) => [Number(k), v]));
  const sets: string[] = [];
  let pids: number[] = [];
  const failSet = new Set(s.failSet ?? []);
  const failGet = new Set(s.failGet ?? []);
  const h = new PriorityHold(() => pids, {
    get: (pid) => {
      if (failGet.has(pid) || !prio.has(pid)) throw new Error("gone");
      return prio.get(pid)!;
    },
    set: (pid, p) => {
      if (failSet.has(pid)) throw new Error("denied");
      sets.push(`${pid}:${p}`);
      prio.set(pid, p);
    },
  });
  const out = s.ops.map((o) => {
    if (o.op === "lower") { pids = o.pids; return h.lower(); }
    if (o.op === "restore") return h.restore();
    return h.size;
  });
  return { out, sets };
}

async function build(): Promise<unknown[]> {
  const cases: unknown[] = [];
  cases.push({ fn: "consts", in: {}, out: { HUMAN_MOVE_PX, AGENT_ECHO_MS, ESC_ECHO_MS, ESC_PASS_LEAD_MS, ACTING_MS, RESUME_QUIET_MS, HUMAN_YIELD_REASON } });
  for (const combo of combos) cases.push({ fn: "hasEsc", in: { combo }, out: hasEsc(combo) });
  for (const s of watchScripts) cases.push({ fn: "watch", in: { name: s.name, ops: s.ops }, out: runWatch(s.ops) });
  for (const s of standbyScripts) cases.push({ fn: "standby", in: { name: s.name, enabled: s.enabled ?? true, running: s.running ?? 0, freed: s.freed, ops: s.ops }, out: await runStandby(s) });
  for (const s of holdScripts) cases.push({ fn: "hold", in: { name: s.name, prio: s.prio, failGet: s.failGet ?? [], failSet: s.failSet ?? [], ops: s.ops }, out: runHold(s) });
  return cases;
}

test("human_yield golden cases match the TypeScript", async () => {
  const cases = await build();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("human_yield", cases);
  const read = readGolden("human_yield");
  assert.equal(read.length, cases.length);
  read.forEach((c, i) => assert.equal(JSON.stringify(c), JSON.stringify(cases[i])));
});
