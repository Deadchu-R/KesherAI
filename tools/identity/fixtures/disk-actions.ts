/** Golden cases for disk_actions.rs (SH2.2): disk-auto-clean.ts, disk-vhdx.ts, disk-win-tasks.ts. Made-up data; nothing runs. */
import { autoCleanNote, autoCleanSettings, DiskAutoClean, isLow, tier1 } from "../../../packages/core/src/disk-auto-clean.js";
import { compactScript, runVhdxCompact, validVhdxPath, vhdxPlan } from "../../../packages/core/src/disk-vhdx.js";
import { runWinTask, winTask, winTaskCards, winTaskScript } from "../../../packages/core/src/disk-win-tasks.js";
import { writeGolden } from "../golden.mjs";

const GB = 1024 ** 3;
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });

for (const s of [null, {}, { on: true }, { on: "true", minPct: "5" }, { on: 1, minPct: 0, minGB: 0 }, { on: true, minPct: 99, minGB: 9999 }, { minPct: 2.5, minGB: 2.4 }, { minPct: -3.5, minGB: 1e30 }, { minPct: null, minGB: true }, { minMB: -1 }, { minMB: 1e9 }, { minMB: 12.5 }, { minMB: "5" }]) add("settings", s, autoCleanSettings((s ?? undefined) as never));
for (const [free, total] of [[0, 0], [1, -1], [10 * GB, 100 * GB], [15 * GB, 100 * GB], [31 * GB, 100 * GB], [29 * GB, 100 * GB], [200 * GB, 2000 * GB]]) add("low", [free, total], isLow(free!, total!, autoCleanSettings(undefined)));

const rec = (id: string, risk: string, action: string, admin: boolean, path = `C:\\made\\${id}`) => ({ id, ruleId: id, path, kind: "dir", bytes: GB, risk, action, admin, he: "א", en: "a" });
const recs = ["safe", "check", "never"].flatMap((risk) => ["clean", "delete", "advice", "empty-recycle"].flatMap((action) => [false, true].map((admin) => rec(`${risk}-${action}-${admin}`, risk, action, admin))));
add("tier1", recs, tier1(recs as never).map((r) => r.id));

const sizes = [0, 1, 1024 ** 2 * 1.5, GB - 1, GB, 1.25 * GB, 1.35 * GB, 2.75 * GB, 5 * GB];
const done = [{ path: "C:\\Users\\someone\\AppData\\cache\\", bytes: 2 * GB }, { path: "/tmp/made/up", bytes: 3 * GB }, { path: "\\\\", bytes: 5 }, { path: "C:\\x\\same1", bytes: GB }, { path: "C:\\x\\same2", bytes: GB }, { path: "last", bytes: 1 }];
for (const freed of sizes) {
  for (const lang of ["he", "en"] as const) {
    const run = { at: 1, freeBefore: 2, freed, done: done.slice(0, sizes.indexOf(freed)), failed: 0 };
    // Both sides of the critical line.
    for (const space of [[5 * GB, 1000 * GB], [120 * GB, 1000 * GB]]) add("note", { run, lang, drive: "C:", space }, autoCleanNote(run, lang, "C:", { free: space[0]!, total: space[1]! }));
  }
}

// Sequences of checks against one cleaner: what each check answered, what it fixed and what it told the phone.
type Turn = { on?: boolean; minMB?: number; now?: number; space?: [number, number] | null; game?: Array<boolean | "throws">; recs?: string[]; freed?: number; lang?: "he" | "en"; throws?: boolean };
const low: [number, number] = [5 * GB, 100 * GB];
const safe = ["safe-clean-false", "safe-delete-false", "check-clean-false"];
const sequences: Turn[][] = [
  [{ on: false }, { on: true, space: null }, { on: true, space: [50 * GB, 100 * GB] }, { on: true, game: [true] }, { on: true, game: ["throws"] }, { on: true, game: [false, true] }, { on: true, recs: ["check-clean-false"] }, { on: true, now: 100, lang: "en" }, { on: true, now: 100 + 6 * 3_600_000 - 1 }, { on: true, now: 100 + 6 * 3_600_000, freed: 0 }, { on: false, now: 1e12 }],
  // Little to free: skipped unless the drive is nearly full; a small real result is told only there.
  [{ on: true, space: [25 * GB, 1000 * GB], minMB: 5000 }, { on: true, space: [25 * GB, 1000 * GB], freed: 1024 ** 2 }],
  [{ on: true, space: [5 * GB, 100 * GB], minMB: 5000, freed: 1024 ** 2, lang: "en" }],
  [{ on: true, space: [25 * GB, 1000 * GB], freed: 500 * 1024 ** 2, lang: "en" }],
];
const byId = new Map(recs.map((r) => [r.id, r]));
for (const turns of sequences) {
  let t: Turn = {};
  let asked = 0;
  let log: unknown[] = [];
  const cleaner = new DiskAutoClean(
    {
      settings: () => ({ on: t.on, ...(t.minMB !== undefined ? { minMB: t.minMB } : {}) }),
      space: async () => {
        if (t.space === null) throw new Error("no drive");
        const [free, total] = t.space ?? low;
        return { free, total };
      },
      recs: async () => (t.recs ?? safe).map((id) => byId.get(id)) as never,
      fix: async (chosen) => {
        log.push(["fix", chosen.map((c) => c.id)]);
        if (t.throws) throw new Error("fix failed");
        const freed = t.freed ?? 3 * GB;
        return { done: [{ id: chosen[0]!.id, mode: "clean" as never, bytes: freed }, { id: "gone", mode: "clean" as never, bytes: 0 }], failed: [{ id: "x", error: "y" }], freed };
      },
      notify: async (title, body) => void log.push(["notify", title, body]),
      lang: () => t.lang ?? "he",
      now: () => t.now ?? 100,
      gameRunning: () => {
        const g = t.game?.[asked++] ?? false;
        if (g === "throws") throw new Error("no signal");
        return g;
      },
    },
    "C:\\",
  );
  const steps: unknown[] = [];
  for (const turn of turns) {
    t = turn;
    asked = 0;
    log = [];
    const out = await cleaner.check().catch((e: Error) => ({ error: e.message }));
    steps.push({ turn, out, log, last: cleaner.lastRun() ?? null });
  }
  cases.push({ fn: "checks", recs, steps });
}

const win = (plat: string) => ({ plat, drive: "C:\\", home: "h", local: "l", roaming: "r", programData: "p", windir: "w", temp: "t" }) as never;
const paths = [
  "C:\\Users\\a\\AppData\\Local\\Docker\\wsl\\data\\ext4.vhdx", "d:\\x.VHDX", "E:\\שלום עולם\\ה.vhdx", "C:\\a..b\\c.vhdx", "C:\\.vhdx", "C:\\a\\.vhdx",
  "", "x.vhdx", "C:x.vhdx", "\\\\server\\share\\x.vhdx", "C:/x.vhdx", "C:\\x.vhd", "C:\\x.vhdx ", "C:\\a\\..\\x.vhdx", "C:\\a\"b.vhdx", "C:\\a'b.vhdx", "C:\\a`b.vhdx", "C:\\$a.vhdx",
  "C:\\a;b.vhdx", "C:\\a&b.vhdx", "C:\\a|b.vhdx", "C:\\a<b.vhdx", "C:\\a>b.vhdx", "C:\\a*b.vhdx", "C:\\a?b.vhdx", "C:\\a\nb.vhdx", "C:\\a\rb.vhdx", "C:\\a\u0000b.vhdx", "C:\\%TEMP%.vhdx",
  `C:\\${"a".repeat(251)}.vhdx`, `C:\\${"a".repeat(252)}.vhdx`, `C:\\${"😀".repeat(126)}.vhdx`,
];
for (const path of paths) {
  const valid = validVhdxPath(path);
  add("path", path, { valid, script: valid ? compactScript(path) : null });
  for (const kind of ["compact", "move"] as const) for (const plat of ["win32", "linux"]) add("plan", { kind, path, windows: plat === "win32" }, vhdxPlan(kind, path, win(plat)));
}
const failing = (why: unknown) => (why as Error).message;
for (const c of [{ plat: "win32", approved: true, sizes: [10, 4] }, { plat: "win32", approved: true, sizes: [4, 10] }, { plat: "win32", approved: false, sizes: [] }, { plat: "linux", approved: true, sizes: [] }, { plat: "win32", approved: true, sizes: [10] }, { plat: "win32", approved: true, sizes: [10, 4], refused: true }]) {
  const log: unknown[] = [];
  const left = [...c.sizes];
  const out = await runVhdxCompact(paths[0]!, c.approved, {
    e: win(c.plat),
    elevatedScript: async (script) => {
      log.push(["script", script]);
      if (c.refused) throw new Error("refused");
    },
    sizeOf: async () => {
      const n = left.shift();
      if (n === undefined) throw new Error("no size");
      return n;
    },
    note: async (entry) => void log.push(["note", entry.path, entry.bytes]),
  }).catch((e) => ({ error: failing(e) }));
  add("compact", c, { out, log });
}

add("cards", null, winTaskCards());
for (const id of ["disk-cleanup", "component-cleanup", "windows-old", "hibernate-off", "Disk-Cleanup", "", "x; rm"]) add("task", id, winTask(id)?.script ?? null);
for (const ids of [[], ["hibernate-off", "disk-cleanup", "disk-cleanup", "evil"], ["windows-old", "component-cleanup"], ["'; exit"]]) add("script", ids, winTaskScript(ids));
for (const c of [{ id: "hibernate-off", confirm: true, plat: "win32", free: [100, 160] }, { id: "windows-old", confirm: true, plat: "win32", free: [160, 100] }, { id: "disk-cleanup", confirm: true, plat: "win32", free: [null, 50] }, { id: "disk-cleanup", confirm: true, plat: "win32", free: [50, null] }, { id: "nope", confirm: true, plat: "win32", free: [] }, { id: "disk-cleanup", confirm: true, plat: "linux", free: [] }, { id: "disk-cleanup", confirm: false, plat: "win32", free: [] }, { id: "component-cleanup", confirm: true, plat: "win32", free: [1, 2], refused: true }]) {
  const log: unknown[] = [];
  const left = [...c.free];
  const out = await runWinTask(c.id, c.confirm, {
    e: win(c.plat),
    elevatedScript: async (script) => {
      log.push(["script", script]);
      if (c.refused) throw new Error("refused");
    },
    freeBytes: async () => {
      const n = left.shift();
      if (n === undefined || n === null) throw new Error("unread");
      return n;
    },
    note: async (entry) => void log.push(["note", entry.task, entry.bytes]),
  }).catch((e) => ({ error: failing(e) }));
  add("run", c, { out, log });
}
writeGolden("disk-actions", cases);
