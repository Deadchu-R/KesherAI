import { test } from "node:test";
import assert from "node:assert/strict";
import { CLEANMGR_SAFE_KEYS, WIN_TASKS, runWinTask, winTask, winTaskCards, winTaskScript, type WinTaskDeps } from "./disk-win-tasks.js";
import { diskEnv } from "./disk-rules.js";

const win = diskEnv("win32", { SystemDrive: "C:", USERPROFILE: "C:\\Users\\x", LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local", APPDATA: "C:\\Users\\x\\AppData\\Roaming", TEMP: "C:\\Users\\x\\AppData\\Local\\Temp", windir: "C:\\Windows" }, "C:\\Users\\x", "C:\\Users\\x\\AppData\\Local\\Temp");

/** Fake deps: records what would run; nothing real is executed. */
function fake(free: number[], plat = win) {
  const ran: string[] = [];
  const notes: Array<{ task: string; bytes: number }> = [];
  const d: WinTaskDeps = {
    e: plat,
    elevatedScript: async (s) => void ran.push(s),
    freeBytes: async () => free.shift() ?? 0,
    note: async (n) => void notes.push(n),
  };
  return { d, ran, notes };
}

test("the command list is fixed: four tasks, all `check`, each with a reason, a risk text and a script", () => {
  assert.deepEqual(WIN_TASKS.map((t) => t.id), ["disk-cleanup", "component-cleanup", "windows-old", "hibernate-off"]);
  for (const t of WIN_TASKS) {
    assert.equal(t.risk, "check");
    assert.ok(t.he && t.en && t.riskHe && t.riskEn && t.script);
  }
});

test("the scripts hold exactly the intended commands and nothing destructive beyond them", () => {
  const all = Object.fromEntries(WIN_TASKS.map((t) => [t.id, t.script]));
  assert.match(all["disk-cleanup"]!, /cleanmgr\.exe.*\/sagerun:4217/);
  assert.match(all["component-cleanup"]!, /Dism\.exe" \/Online \/Cleanup-Image \/StartComponentCleanup/);
  assert.doesNotMatch(all["component-cleanup"]!, /ResetBase/i);
  assert.match(all["hibernate-off"]!, /powercfg\.exe" \/h off/);
  assert.match(all["windows-old"]!, /Previous Installations/);
  for (const s of Object.values(all)) assert.doesNotMatch(s, /Remove-Item|\brm\b|del |format|Invoke-Expression|iex /i);
});

test("the plain Disk Cleanup set leaves out the Recycle Bin and Windows.old (each has its own confirmed task)", () => {
  assert.ok(!CLEANMGR_SAFE_KEYS.some((k) => /recycle|previous installations/i.test(k)));
  assert.doesNotMatch(winTask("disk-cleanup")!.script, /Recycle|Previous Installations/);
});

test("unknown ids and non-strings are refused; there is no free text in the list's lookup", () => {
  assert.equal(winTask("format c:"), undefined);
  assert.equal(winTask({ id: "disk-cleanup" }), undefined);
  assert.equal(winTaskScript(["nope", "powercfg /h on"]), "");
  assert.equal(winTaskScript(["hibernate-off", "hibernate-off"]), WIN_TASKS[3]!.script);
});

test("the cards given to the screen never carry a script", () => {
  for (const c of winTaskCards()) assert.ok(!("script" in c));
});

test("a run needs the confirmation, Windows and a known id: otherwise nothing runs", async () => {
  const a = fake([10, 20]);
  await assert.rejects(runWinTask("hibernate-off", false, a.d), /confirmation/);
  await assert.rejects(runWinTask("bogus", true, a.d), /Not a known/);
  const l = fake([10, 20], diskEnv("linux", {}, "/home/x", "/tmp"));
  await assert.rejects(runWinTask("hibernate-off", true, l.d), /Windows only/);
  assert.deepEqual([...a.ran, ...l.ran, ...a.notes, ...l.notes], []);
});

test("a confirmed run elevates the task's own script once and records the freed space in the ledger", async () => {
  const f = fake([100, 4_000]);
  const r = await runWinTask("hibernate-off", true, f.d);
  assert.deepEqual(r, { id: "hibernate-off", freed: 3_900 });
  assert.deepEqual(f.ran, [winTask("hibernate-off")!.script]);
  assert.deepEqual(f.notes, [{ task: "hibernate-off", bytes: 3_900 }]);
});

test("a failing tool is not recorded as done", async () => {
  const f = fake([1, 2]);
  f.d.elevatedScript = async () => {
    throw new Error("refused");
  };
  await assert.rejects(runWinTask("component-cleanup", true, f.d), /refused/);
  assert.deepEqual(f.notes, []);
});
