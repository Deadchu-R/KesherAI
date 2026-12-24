import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hangWatchdog } from "./hang-watchdog.js";

/** `answerMs` is long where a stack is expected (a busy CI machine is slow to give it) and short where none can come. */
function watched(t: TestContext, answerMs = 30_000) {
  const dir = mkdtempSync(join(tmpdir(), "kesher-hang-"));
  const out = join(dir, "report.txt");
  writeFileSync(out, "");
  const dog = hangWatchdog({ label: "x", quietMs: 200, checkMs: 100, answerMs, out });
  t.after(async () => {
    await dog.stop();
    rmSync(dir, { recursive: true, force: true });
  });
  return { dog, report: () => readFileSync(out, "utf8") };
}

/** Lets the watching thread start and take the step before this thread is blocked. */
const started = () => new Promise((ok) => setTimeout(ok, 100));
const block = (ms: number) => void Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

test("a loop that never yields is named with its function", async (t) => {
  const { dog, report } = watched(t);
  dog.step("before the loop");
  await started();
  (function spinsHere() {
    const end = Date.now() + 40_000;
    while (!report().includes("main thread stack:") && Date.now() < end);
  })();
  assert.match(report(), /\[x hang\] no step for [\s\S]*before the loop/);
  assert.match(report(), /main thread stack: [\s\S]*at spinsHere \([^)]*hang-watchdog\.test\.ts:/);
});

test("a native block is told apart from a loop", async (t) => {
  const { dog, report } = watched(t, 1000);
  dog.step("before the wait");
  await started();
  spawnSync(process.execPath, ["-e", "setTimeout(() => {}, 5000)"]);
  assert.match(report(), /main thread stack: none: no JavaScript ran .* native call/);
});

test("a block inside a stream's write is said", async (t) => {
  const { dog, report } = watched(t);
  const stream = { write: () => block(3000) };
  dog.markWrites(stream);
  dog.step("before the write");
  await started();
  stream.write();
  assert.match(report(), /inside process\.stdout\.write/);
});
