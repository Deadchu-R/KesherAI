import { test } from "node:test";
import assert from "node:assert/strict";
import type { DiskRec } from "./disk-rules.js";
import { AUTO_CLEAN_GAP_MS, autoCleanNote, autoCleanSettings, DiskAutoClean, isLow, tier1, type AutoCleanSettings } from "./disk-auto-clean.js";

const GB = 1024 ** 3;
const rec = (id: string, o: Partial<DiskRec> = {}): DiskRec => ({ id, ruleId: id, path: `C:\\Users\\me\\AppData\\Local\\${id}`, kind: "dir", bytes: GB, risk: "safe", action: "clean", admin: false, he: "", en: "", ...o });
const recs = [rec("Temp"), rec("D3DSCache", { action: "delete" }), rec("node_modules", { risk: "check", action: "quarantine" }), rec("Recycle", { action: "empty-recycle" }), rec("WinUpdate", { admin: true }), rec("vhdx", { risk: "never", action: "advice" })];

test("settings: off by default, research defaults, limits", () => {
  assert.deepEqual(autoCleanSettings(undefined), { on: false, minPct: 15, minGB: 30 });
  assert.deepEqual(autoCleanSettings({ on: true, minPct: 99, minGB: -3 }), { on: true, minPct: 50, minGB: 1 });
});

test("isLow: under 15 % or under 30 GB", () => {
  const s = { minPct: 15, minGB: 30 };
  assert.equal(isLow(100 * GB, 1000 * GB, s), true);
  assert.equal(isLow(29 * GB, 100 * GB, s), true);
  assert.equal(isLow(200 * GB, 1000 * GB, s), false);
  assert.equal(isLow(1, 0, s), false);
});

test("tier1: only safe clean/delete without admin; never check, advice, Recycle Bin or admin", () => {
  assert.deepEqual(tier1(recs).map((r) => r.id), ["Temp", "D3DSCache"]);
});

const make = (settings: AutoCleanSettings, free: number, now: { t: number }, gameRunning?: () => boolean | Promise<boolean>) => {
  const fixed: string[][] = [];
  const notes: string[] = [];
  const c = new DiskAutoClean(
    {
      settings: () => settings,
      space: async () => ({ free, total: 1000 * GB }),
      recs: async () => recs,
      fix: async (chosen) => {
        fixed.push(chosen.map((x) => x.id));
        return { done: chosen.map((x) => ({ id: x.id, mode: "cleaned", bytes: x.bytes })), failed: [], freed: chosen.length * GB };
      },
      notify: async (title, body) => void notes.push(`${title} | ${body}`),
      lang: () => "en",
      now: () => now.t,
      ...(gameRunning ? { gameRunning } : {}),
    },
    "C:\\",
  );
  return { c, fixed, notes };
};

test("check: does nothing while off or while the drive has room", async () => {
  const now = { t: 1e12 };
  const off = make({}, 1 * GB, now);
  assert.deepEqual(await off.c.check(), { ran: false, why: "off" });
  const roomy = make({ on: true }, 500 * GB, now);
  assert.deepEqual(await roomy.c.check(), { ran: false, why: "not-low" });
  assert.equal(off.fixed.length + roomy.fixed.length, 0);
});

test("check: low drive cleans Tier 1 once, tells the phone without the user name, waits 6 hours", async () => {
  const now = { t: 1e12 };
  const m = make({ on: true }, 10 * GB, now);
  const r = await m.c.check();
  assert.equal(r.ran, true);
  assert.deepEqual(m.fixed, [["Temp", "D3DSCache"]]);
  assert.equal(m.notes.length, 1);
  assert.match(m.notes[0]!, /^🧹 Freed 2\.0 GB on C: \|/);
  assert.doesNotMatch(m.notes[0]!, /me\\|Users/);
  assert.deepEqual(await m.c.check(), { ran: false, why: "too-soon" });
  now.t += AUTO_CLEAN_GAP_MS;
  assert.equal((await m.c.check()).ran, true);
});

test("autoCleanNote: Hebrew", () => {
  const n = autoCleanNote({ at: 0, freeBefore: 0, freed: 3 * GB, done: [{ path: "C:\\x\\Temp", bytes: 3 * GB }], failed: 0 }, "he", "C:");
  assert.equal(n.title, "🧹 פונו 3.0 GB ב-C:");
  assert.match(n.body, /Temp 3\.0 GB/);
});

test("check: a running game skips with game, no fix, no 6 hour gap; after it closes the next check cleans", async () => {
  const now = { t: 1e12 };
  const game = { on: true };
  const m = make({ on: true }, 10 * GB, now, () => game.on);
  assert.deepEqual(await m.c.check(), { ran: false, why: "game" });
  assert.equal(m.fixed.length, 0);
  assert.equal(m.c.lastRun(), undefined);
  now.t += 30 * 60_000;
  game.on = false;
  const r = await m.c.check();
  assert.equal(r.ran, true);
  assert.equal(m.fixed.length, 1);
});

test("check: an error from the game signal skips", async () => {
  const m = make({ on: true }, 10 * GB, { t: 1e12 }, async () => {
    throw new Error("no signal");
  });
  assert.deepEqual(await m.c.check(), { ran: false, why: "game" });
  assert.equal(m.fixed.length, 0);
});

test("check: a game that starts after the drive was found low still stops the fix", async () => {
  let calls = 0;
  const m = make({ on: true }, 10 * GB, { t: 1e12 }, () => ++calls > 1);
  assert.deepEqual(await m.c.check(), { ran: false, why: "game" });
  assert.equal(m.fixed.length, 0);
});
