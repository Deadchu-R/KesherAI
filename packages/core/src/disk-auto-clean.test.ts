import { test } from "node:test";
import assert from "node:assert/strict";
import type { DiskRec } from "./disk-rules.js";
import { AUTO_CLEAN_GAP_MS, AutoCleanDrives, autoCleanNote, autoCleanSettings, DiskAutoClean, isCritical, isLow, outsideWorkTemp, tier1, type AutoCleanSettings } from "./disk-auto-clean.js";

const GB = 1024 ** 3;
const rec = (id: string, o: Partial<DiskRec> = {}): DiskRec => ({ id, ruleId: id, path: `C:\\Users\\me\\AppData\\Local\\${id}`, kind: "dir", bytes: GB, risk: "safe", action: "clean", admin: false, he: "", en: "", ...o });
const recs = [rec("Temp"), rec("D3DSCache", { action: "delete" }), rec("node_modules", { risk: "check", action: "quarantine" }), rec("Recycle", { action: "empty-recycle" }), rec("WinUpdate", { admin: true }), rec("vhdx", { risk: "never", action: "advice" })];

test("settings: off by default, research defaults, limits", () => {
  assert.deepEqual(autoCleanSettings(undefined), { on: false, minPct: 15, minGB: 30, minMB: 500 });
  assert.deepEqual(autoCleanSettings({ on: true, minPct: 99, minGB: -3 }), { on: true, minPct: 50, minGB: 1, minMB: 500 });
  assert.equal(autoCleanSettings({ minMB: -5 }).minMB, 0);
  assert.equal(autoCleanSettings({ minMB: 2000 }).minMB, 2000);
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

const run = (freed: number) => ({ at: 0, freeBefore: 0, freed, done: [{ path: "C:\\x\\Temp", bytes: freed }], failed: 0 });

test("isCritical: under 20 GB, or under 10 % of a small drive", () => {
  assert.equal(isCritical(19 * GB, 1000 * GB), true);
  assert.equal(isCritical(20 * GB, 1000 * GB), false);
  assert.equal(isCritical(100 * GB, 1000 * GB), false);
  assert.equal(isCritical(7 * GB, 64 * GB), false);
  assert.equal(isCritical(6 * GB, 64 * GB), true);
  assert.equal(isCritical(0, 0), false);
});

test("autoCleanNote: a routine check names the drive and its free space, never nearly full", () => {
  const he = autoCleanNote(run(3 * GB), "he", "E:", { free: 120 * GB, total: 1000 * GB });
  assert.equal(he.title, "🧹 בדיקה שגרתית: פונו 3.0 GB ב-E:");
  assert.match(he.body, /Temp 3\.0 GB/);
  assert.match(he.body, /120\.0 GB/);
  assert.doesNotMatch(he.body, /כמעט מלא/);
  const en = autoCleanNote(run(3 * GB), "en", "E:", { free: 120 * GB, total: 1000 * GB });
  assert.equal(en.title, "🧹 Routine check: freed 3.0 GB on E:");
  assert.match(en.body, /120\.0 GB free on E:/);
  assert.doesNotMatch(en.body, /nearly full/);
});

test("autoCleanNote: nearly full only under the critical line, with the real free space", () => {
  const he = autoCleanNote(run(3 * GB), "he", "E:", { free: 5 * GB, total: 1000 * GB });
  assert.equal(he.title, "🧹 פונו 3.0 GB ב-E:");
  assert.match(he.body, /^הכונן E: כמעט מלא: נשארו 5\.0 GB פנויים/);
  const en = autoCleanNote(run(3 * GB), "en", "E:", { free: 5 * GB, total: 1000 * GB });
  assert.match(en.body, /^Drive E: is nearly full: 5\.0 GB free/);
});

test("check: less than the minimum to free cleans nothing and tells nothing, unless the drive is nearly full", async () => {
  const MB = 1024 ** 2;
  const tried = async (free: number, known: number, freed = known, minMB?: number) => {
    let fixes = 0;
    const notes: string[] = [];
    const c = new DiskAutoClean(
      { settings: () => ({ on: true, ...(minMB !== undefined ? { minMB } : {}) }), space: async () => ({ free, total: 1000 * GB }), recs: async () => [rec("Temp", { bytes: known / 2 }), rec("D3DSCache", { bytes: known / 2 })], fix: async () => (fixes++, { done: [], failed: [], freed }), notify: async (t) => void notes.push(t) },
      "E:\\",
    );
    const r = await c.check();
    return { why: r.ran ? "ran" : r.why, fixes, notes: notes.length, ran: c.lastRun() !== undefined };
  };
  assert.deepEqual(await tried(100 * GB, 499 * MB), { why: "too-little", fixes: 0, notes: 0, ran: false });
  assert.deepEqual(await tried(100 * GB, 500 * MB), { why: "ran", fixes: 1, notes: 1, ran: true });
  assert.deepEqual(await tried(100 * GB, 50 * MB, 50 * MB, 20), { why: "ran", fixes: 1, notes: 1, ran: true });
  // The index was older than the drive: the estimate was enough but little was really freed.
  assert.deepEqual(await tried(100 * GB, 2 * GB, MB), { why: "ran", fixes: 1, notes: 0, ran: true });
  assert.deepEqual(await tried(5 * GB, MB), { why: "ran", fixes: 1, notes: 1, ran: true });
  assert.deepEqual(await tried(5 * GB, MB, 0), { why: "ran", fixes: 1, notes: 0, ran: true });
});

const C = { root: "C:\\", key: "", system: true, label: "C:" };
const E = { root: "E:\\", key: "e", system: false, label: "E:" };
test("outsideWorkTemp: KesherAI's work temp and what is in it are never cleaned alone", () => {
  const list = [rec("a", { path: "E:\\KesherAI-data\\tmp" }), rec("b", { path: "e:\\kesherai-data\\TMP\\x\\cache" }), rec("c", { path: "E:\\KesherAI-data" }), rec("d", { path: "E:\\Game\\DerivedDataCache" })];
  assert.deepEqual(outsideWorkTemp(list, "E:\\KesherAI-data\\tmp", { plat: "win32" }).map((r) => r.id), ["d"]);
  assert.equal(outsideWorkTemp(list, undefined, { plat: "win32" }).length, 4);
});

const many = (free: Record<string, number>, indexAt: Record<string, string | undefined> = {}) => {
  const now = { t: Date.parse("2026-01-02T00:00:00Z") };
  const fixed: string[] = [];
  const scanned: string[] = [];
  const notes: string[] = [];
  const c = new AutoCleanDrives({
    settings: () => ({ on: true }),
    drives: async () => [C, E],
    space: async (d) => ({ free: free[d.root]!, total: 1000 * GB }),
    indexAt: async (d) => indexAt[d.root],
    scan: (d) => void scanned.push(d.root),
    recs: async () => recs,
    fix: async (d) => {
      fixed.push(d.root);
      return { done: [], failed: [], freed: GB };
    },
    notify: async (title) => void notes.push(title),
    lang: () => "en",
    now: () => now.t,
  });
  return { c, fixed, scanned, notes, now };
};

test("drives: the low KesherAI drive is cleaned and named, the roomy system drive is left", async () => {
  const m = many({ "C:\\": 500 * GB, "E:\\": 10 * GB }, { "E:\\": "2026-01-01T12:00:00Z" });
  await m.c.check();
  assert.deepEqual(m.fixed, ["E:\\"]);
  assert.match(m.notes.join(), /on E:/);
  assert.equal(m.c.lastRun()?.freed, GB);
  assert.deepEqual(m.scanned, []);
});

test("drives: a low data drive with no fresh index is scanned once a day, then cleaned", async () => {
  const at: Record<string, string | undefined> = {};
  const m = many({ "C:\\": 500 * GB, "E:\\": 10 * GB }, at);
  await m.c.check();
  await m.c.check();
  assert.deepEqual(m.scanned, ["E:\\"]);
  assert.deepEqual(m.fixed, []);
  at["E:\\"] = new Date(m.now.t).toISOString();
  await m.c.check();
  assert.deepEqual(m.fixed, ["E:\\"]);
});

test("drives: two checks at once run one after the other", async () => {
  const m = many({ "C:\\": 10 * GB, "E:\\": 10 * GB }, { "E:\\": "2026-01-01T12:00:00Z" });
  await Promise.all([m.c.check(), m.c.check()]);
  assert.deepEqual(m.fixed, ["C:\\", "E:\\"]);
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
