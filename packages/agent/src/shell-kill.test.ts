import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { killTree, runShell, spawnShell } from "./shell.js";

const posix = { skip: process.platform === "win32" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A command whose child program writes `marker` after 2 s unless it is stopped with the shell. */
const lateWriter = (marker: string) => `(sleep 2; touch '${marker}') & wait`;

/** Runs `body` with a fresh marker path, then checks the child program never got to write it. */
async function childIsStopped(body: (marker: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "kill-tree-"));
  try {
    const marker = join(dir, "marker");
    await body(marker);
    await sleep(2600); // flake-scan-ok: proves absence; the marker would be written at 2 s
    assert.equal(existsSync(marker), false, "the child program kept running");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a timeout stops the command's child programs too", posix, async () => {
  await childIsStopped(async (marker) => {
    const r = await runShell(lateWriter(marker), process.cwd(), 300, new AbortController().signal);
    assert.match(r.status, /timeout/);
  });
});

test("Stop stops the command's child programs too", posix, async () => {
  await childIsStopped(async (marker) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 300);
    const r = await runShell(lateWriter(marker), process.cwd(), 30_000, stop.signal);
    assert.match(r.status, /stop/);
  });
});

test("a command stopped for waiting for input takes its child programs with it", posix, async () => {
  await childIsStopped(async (marker) => {
    const r = await runShell(`echo 'Continue? [y/n]'; ${lateWriter(marker)}`, process.cwd(), 30_000, new AbortController().signal, undefined, {}, undefined, 300);
    assert.match(r.status, /keyboard input/);
  });
});

test("a child program is stopped even when the shell itself has already exited", posix, async () => {
  await childIsStopped(async (marker) => {
    const r = await runShell(`(sleep 2; touch '${marker}') &`, process.cwd(), 300, new AbortController().signal);
    assert.match(r.status, /timeout/);
  });
});

test("when KesherAI exits, a command still running is stopped with its child programs", posix, async () => {
  await childIsStopped(async (marker) => {
    const script = `import { runShell } from ${JSON.stringify(new URL("./shell.ts", import.meta.url).href)};
void runShell(${JSON.stringify(lateWriter(marker))}, process.cwd(), 30_000, new AbortController().signal);
setTimeout(() => process.exit(0), 300);`;
    await new Promise<void>((done, fail) => execFile(process.execPath, ["--import", "tsx", "--input-type=module", "-e", script], { timeout: 30_000 }, (err) => (err ? fail(err) : done())));
  });
});

test("killTree never signals KesherAI itself, its own group or every process", posix, (t) => {
  const signalled = t.mock.method(process, "kill", () => true);
  for (const pid of [undefined, 0, 1, -1, -5, 1.5, Number.NaN, process.pid]) killTree(pid);
  assert.equal(signalled.mock.callCount(), 0);
});

test("killTree with only a pid (a command left from a previous run) stops the child programs too", posix, async () => {
  await childIsStopped(async (marker) => {
    const child = spawnShell(lateWriter(marker), process.cwd());
    await sleep(300);
    killTree(child.pid);
  });
});
