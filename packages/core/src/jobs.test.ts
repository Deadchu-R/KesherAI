import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeFileSync } from "node:fs";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import type { spawn, SpawnOptions } from "node:child_process";
import { JobStore, WIN_LAUNCH } from "./jobs.js";

test("a job runs detached, its output and exit code are read back, and it is found again by key", { skip: process.platform === "win32" }, async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-jobs-"));
  const jobs = new JobStore(dir);
  const rec = await jobs.start("build:x", "sh", ["-c", "echo hello; exit 3"]);
  const s = await jobs.wait(rec, { timeoutMs: 10_000 });
  assert.equal(s.state, "done");
  assert.equal(s.code, 3);
  assert.match(s.output, /hello/);
  // A new store (KesherAI restarted) finds the same job.
  const again = await new JobStore(dir).find("build:x");
  assert.equal(again?.id, rec.id);
  assert.equal(again?.code, 3);
});

test("a running job is reported as running, and stop ends it", { skip: process.platform === "win32" }, async () => {
  const jobs = new JobStore(await mkdtemp(join(tmpdir(), "kesher-jobs-")));
  const rec = await jobs.start("long", "sleep", ["30"]);
  assert.equal((await jobs.state(rec)).state, "running");
  assert.equal((await jobs.running()).length, 1);
  jobs.stop(rec);
  const s = await jobs.wait(rec, { timeoutMs: 5000 });
  assert.notEqual(s.state, "running");
});

test("running() reads only the end of a live job's log and skips jobs whose process is gone", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-jobs-tail-"));
  try {
    const jobs = new JobStore(dir);
    const rec = (id: string, pid: number | undefined, startedAt: string) => ({ id, key: `k-${id}`, file: "x", args: [], log: join(dir, `${id}.log`), ...(pid ? { pid } : {}), startedAt });
    // A live job (this test's own process) with a big log and no exit marker yet.
    await writeFile(join(dir, "live.json"), JSON.stringify(rec("live", process.pid, "2026-12-08T10:00:00Z")));
    await writeFile(join(dir, "live.log"), "line\n".repeat(400_000));
    // A live job whose log already ends with the marker (the process may still be closing).
    await writeFile(join(dir, "ended.json"), JSON.stringify(rec("ended", process.pid, "2026-12-08T09:00:00Z")));
    await writeFile(join(dir, "ended.log"), "built\n".repeat(10_000) + "__KESHER_EXIT__ 0\n");
    // A job without a process.
    await writeFile(join(dir, "gone.json"), JSON.stringify(rec("gone", undefined, "2026-12-08T11:00:00Z")));
    const r = await jobs.running();
    assert.deepEqual(r.map((j) => [j.id, j.state, j.output]), [["live", "running", ""]]);
    // The full reading still has the log.
    assert.equal((await jobs.find("k-ended"))?.state, "done");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

interface Call {
  file: string;
  args: string[];
  opts: SpawnOptions;
}

/** What a real cmd does on its way to the command: it creates the proof file named in its command line. */
function cmdReaches(line: string): void {
  writeFileSync(/type nul > "([^"]+)"/.exec(line)![1]!, "");
}

/** A Windows machine whose PowerShell prints `says` and ends with `code`. */
function fakeWindows(says: string, code: number): { calls: Call[]; spawn: typeof spawn } {
  const calls: Call[] = [];
  const fake = (file: string, args: string[], opts: SpawnOptions) => {
    calls.push({ file, args, opts });
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { pid: 999, stdout, unref: () => undefined, kill: () => true });
    if (file !== "powershell.exe") cmdReaches(args.at(-1)!);
    else if (says) cmdReaches(opts.env!.KESHER_JOB_ARGS!);
    if (file === "powershell.exe")
      setImmediate(() => {
        if (says) stdout.write(says);
        setImmediate(() => child.emit("exit", code));
      });
    return child;
  };
  return { calls, spawn: fake as unknown as typeof spawn };
}

test("Windows: a job starts through PowerShell with a console without a window, and keeps cmd's process id", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-jobs-win-"));
  try {
    const win = fakeWindows("4321\r\n", 0);
    const rec = await new JobStore(dir, { platform: "win32", spawn: win.spawn }).start("k", "C:/u/RunUAT.bat", ["BuildCookRun"], { env: { PSModulePath: "m" } });
    assert.equal(rec.pid, 4321);
    assert.equal(win.calls.length, 1);
    const [ps] = win.calls;
    assert.equal(ps!.args.at(-1), WIN_LAUNCH);
    assert.equal(ps!.opts.windowsHide, true);
    // Detached would give PowerShell (and so the job) no console.
    assert.equal(ps!.opts.detached, undefined);
    assert.match(ps!.opts.env!.KESHER_JOB_ARGS!, /^\/d \/v:on \/s \/c "type nul >> ".+\.log" && type nul > ".+\.log\.ran" && \(call "C:\/u\/RunUAT\.bat" "BuildCookRun" < nul >> ".+\.log" 2>&1 & echo __KESHER_EXIT__ !ERRORLEVEL! >> ".+\.log"\)"$/);
    assert.equal(ps!.opts.env!.KESHER_JOB_PSMODULEPATH, "m");
    assert.match(WIN_LAUNCH, /CreateNoWindow = \$true/);
    assert.doesNotMatch(WIN_LAUNCH, /"/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Windows: when PowerShell cannot start it the job runs detached, and an unclear start is not run again", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-jobs-win-"));
  try {
    const failed = fakeWindows("", 1);
    const rec = await new JobStore(dir, { platform: "win32", spawn: failed.spawn }).start("k", "tool.exe", []);
    assert.equal(rec.pid, 999);
    assert.equal(failed.calls.length, 2);
    assert.equal(failed.calls[1]!.opts.detached, true);
    const unclear = fakeWindows("", 0);
    await assert.rejects(new JobStore(dir, { platform: "win32", spawn: unclear.spawn }).start("k2", "tool.exe", []), /did not say.*\.log$/);
    assert.equal(unclear.calls.length, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("Windows: a PowerShell that cannot even be spawned (blocked) still runs the job detached", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-jobs-win-"));
  try {
    const win = fakeWindows("", 0);
    const blocked = ((file: string, args: string[], opts: SpawnOptions) => {
      if (file === "powershell.exe") throw Object.assign(new Error("spawn UNKNOWN"), { code: "UNKNOWN" });
      return win.spawn(file, args, opts);
    }) as unknown as typeof spawn;
    const rec = await new JobStore(dir, { platform: "win32", spawn: blocked }).start("k", "tool.exe", []);
    assert.equal(rec.pid, 999);
    assert.equal(win.calls.length, 1);
    assert.equal(win.calls[0]!.opts.detached, true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

/**
 * A Windows machine where PowerShell says the id of a cmd that is already gone: the first `lost` times cmd never reached
 * the command (nothing in the log), after that it runs the whole job before anyone looks.
 */
function shortLivedCmd(lost: number): { launches: () => number; spawn: typeof spawn } {
  let launches = 0;
  const fake = (_file: string, _args: string[], opts: SpawnOptions) => {
    const line = opts.env!.KESHER_JOB_ARGS!;
    if (++launches > lost) {
      cmdReaches(line);
      writeFileSync(/type nul >> "([^"]+)"/.exec(line)![1]!, "built\n__KESHER_EXIT__ 3 \n", { flag: "a" });
    }
    const stdout = new PassThrough();
    const child = Object.assign(new EventEmitter(), { stdout, unref: () => undefined, kill: () => true });
    // No process has this id.
    setImmediate(() => stdout.write("999999999\r\n"));
    return child;
  };
  return { launches: () => launches, spawn: fake as unknown as typeof spawn };
}

test("Windows: a cmd that ends before reaching the command is started once more, a job that ran never is", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-jobs-win-"));
  try {
    const run = async (lost: number) => {
      const win = shortLivedCmd(lost);
      const jobs = new JobStore(dir, { platform: "win32", spawn: win.spawn });
      const s = await jobs.wait(await jobs.start(`k${lost}`, "tool.exe", []), { timeoutMs: 5000 });
      return { launches: win.launches(), s, log: await readFile(s.log, "utf8") };
    };
    const quick = await run(0);
    assert.deepEqual([quick.launches, quick.s.state, quick.s.code], [1, "done", 3]);
    const once = await run(1);
    assert.deepEqual([once.launches, once.s.state, once.s.code], [2, "done", 3]);
    assert.match(once.log, /starting it once more\.\nbuilt/);
    const never = await run(9);
    assert.deepEqual([never.launches, never.s.state], [2, "stopped"]);
    assert.match(never.s.output, /did not run/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
