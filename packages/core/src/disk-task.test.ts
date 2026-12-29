import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { win32 } from "node:path";
import Fastify from "fastify";
import { DiskScanTask, elevatedScanCommand, installScript, removeScript, SCAN_TASK, scanTaskPaths, type DiskScanTaskDeps, type RunProgram } from "./disk-task.js";
import { diskScanPermissionRoutes } from "./routes/disk-scan-permission.js";

const env = { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows" };
const { exe, out } = scanTaskPaths(env);
const scanner = Buffer.from("scanner");
const sha = createHash("sha256").update(scanner).digest("hex");
const xml = (command = exe, args = "task") => `<Task><Actions><Exec><Command>${command}</Command><Arguments>${args}</Arguments></Exec></Actions></Task>`;

/** A fake computer: files by path, and every program started. */
function fake(files: Record<string, string | Buffer> = {}, over: Partial<DiskScanTaskDeps> = {}, taskXml?: string) {
  const calls: Array<{ file: string; args: string[] }> = [];
  const run: RunProgram = async (file, args) => {
    calls.push({ file, args });
    if (args[0] === "/Query") return { code: taskXml ? 0 : 1, out: taskXml ?? "" };
    return { code: 0, out: "" };
  };
  const task = new DiskScanTask({
    platform: "win32",
    env,
    binary: "C:\\app\\kesher-disk-scan.exe",
    sha256: sha,
    run,
    exists: (p) => p in files,
    read: async (p) => {
      if (!(p in files)) throw new Error("ENOENT");
      return Buffer.from(files[p]!);
    },
    pollMs: 1,
    maxWaitMs: 200,
    ...over,
  });
  return { task, calls, files };
}

test("the install script checks the copy it made, and the task takes no input", () => {
  const s = installScript("C:\\Users\\O'Neil\\app\\kesher-disk-scan.exe", sha);
  assert.ok(!s.includes("O'Neil"), "the source path travels encoded");
  // The bytes that were checked are the bytes written; the source is read once and never copied as a file.
  assert.ok(s.indexOf("ReadAllBytes($src)") < s.indexOf("ComputeHash($bytes)") && s.indexOf("exit 4") < s.indexOf("WriteAllBytes($new, $bytes)"));
  assert.ok(!s.includes("[IO.File]::Copy"));
  assert.equal(s.split("$src").length - 1, 2);
  // An older task of this name is deleted (only after the check passed), and the new one is created, never updated.
  assert.ok(s.indexOf("exit 4") < s.indexOf("DeleteTask(") && s.indexOf("DeleteTask(") < s.indexOf("RegisterTaskDefinition"));
  assert.match(s, /RegisterTaskDefinition\('KesherAI Disk Scan', \$task, 2, /);
  assert.ok(s.indexOf("exit 4") < s.indexOf("RegisterTaskDefinition"));
  assert.match(s, /PSModulePath = "\$PSHOME\\Modules"/);
  assert.match(s, /\$action\.Arguments = 'task'/);
  assert.match(s, /\(A;;FRFX;;;\$owner\)/);
  assert.match(s, /Protect \$out \$owner/);
  assert.ok(!/\$env:(?!PSModulePath)/.test(s), "no path comes from the environment");
  assert.throws(() => installScript("C:\\a.exe", ""));
  assert.throws(() => installScript("C:\\a.exe", "x'; calc; '"));
  assert.match(removeScript(), /DeleteTask\('KesherAI Disk Scan', 0\)/);
});

test("the whole install script fits on Windows' command line, encoded", () => {
  const long = `C:\\Users\\${"u".repeat(200)}\\kesher-disk-scan.exe`;
  const text = `try {\n${installScript(long, sha)}\n} catch { exit 1 }`;
  assert.ok(Buffer.from(text, "utf16le").toString("base64").length < 32_000);
});

test("the elevated command carries the script outside the command text", () => {
  const c = elevatedScanCommand("Write-Output 'x'", env);
  assert.equal(c.file, "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  assert.equal(c.env.KESHER_DS_SCRIPT, "Write-Output 'x'");
  assert.ok(!c.args.join(" ").includes("Write-Output"));
  assert.match(c.args.at(-1)!, /-Verb RunAs/);
  // A declined prompt must not end as exit code 0.
  assert.match(c.args.at(-1)!, /^\$ErrorActionPreference = 'Stop'; /);
  assert.ok(c.args.at(-1)!.indexOf("$null -eq $p.ExitCode") < c.args.at(-1)!.indexOf("exit $p.ExitCode"));
});

test("status: unavailable without a checksum, off before, on after; a task that runs something else is not on", async () => {
  assert.equal(await fake({}, { sha256: "" }).task.status(), "unavailable");
  assert.equal(await fake().task.status(), "off");
  assert.equal(await fake({ [exe]: scanner }, {}, xml()).task.status(), "on");
  assert.equal(await fake({ [exe]: "older" }, {}, xml()).task.status(), "outdated");
  assert.equal(await fake({ [exe]: scanner }, {}, xml("C:\\evil.exe")).task.status(), "off");
  assert.equal(await fake({ [exe]: scanner }, {}, xml(exe, "task x")).task.status(), "off");
  assert.equal(await fake({}, { platform: "linux" }).task.status(), undefined);
});

test("nothing elevated happens without a checksum or outside Windows", async () => {
  for (const over of [{ sha256: "" }, { platform: "darwin" }]) {
    const f = fake({}, over);
    assert.equal(await f.task.allow(), 1);
    assert.equal(f.calls.length, 0);
  }
});

const index = (at: string) => JSON.stringify({ at, ms: 1, root: "C:\\", engine: "mft", entries: 1, partial: false, tree: { n: "C:\\", b: 1, c: 1 } });

test("a scan starts the task and takes the new result; a drive the run did not cover goes to the walker", async () => {
  const c = win32.join(out, "c.json");
  const done = win32.join(out, "done.json");
  const files: Record<string, string> = { [c]: index("2026-01-01T00:00:00Z"), [done]: '{"at":1,"drives":["C"]}' };
  const writes = (next: Record<string, string>): RunProgram => async (_file, args) => {
    assert.deepEqual(args, ["/Run", "/TN", `\\${SCAN_TASK}`]);
    Object.assign(files, next);
    return { code: 0, out: "" };
  };
  const fresh = fake(files, { run: writes({ [c]: index("2026-02-01T00:00:00Z"), [done]: '{"at":2,"drives":["C"]}' }) });
  assert.equal((await fresh.task.scan("C:\\"))?.at, "2026-02-01T00:00:00Z");
  const other = fake(files, { run: writes({ [done]: '{"at":3,"drives":["C"]}' }) });
  assert.equal(await other.task.scan("D:\\"), undefined);
  const refused = fake(files, { run: async () => ({ code: 1, out: "" }) });
  assert.equal(await refused.task.scan("C:\\"), undefined);
});

test("the permission route answers only a confirmed tap on the computer", async () => {
  const f = fake();
  const app = Fastify();
  diskScanPermissionRoutes(app, f.task);
  const post = (payload: object, headers: Record<string, string> = {}, remoteAddress = "127.0.0.1") => app.inject({ method: "POST", url: "/api/pc-health/disk/scan-permission", payload, headers: { host: "localhost", ...headers }, remoteAddress });
  assert.equal((await post({ allow: true, confirm: true }, {}, "192.168.1.9")).statusCode, 403);
  assert.equal((await post({ allow: true, confirm: true }, { "x-forwarded-for": "1.2.3.4" })).statusCode, 403);
  assert.equal((await post({ allow: true })).statusCode, 400);
  assert.equal(f.calls.length, 0);
  assert.equal((await post({ allow: true, confirm: true })).statusCode, 200);
  assert.ok(f.calls.some((c) => c.file.endsWith("powershell.exe")));
  await app.close();
});
