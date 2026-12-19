import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { childExecArgv, heavyQueueLength, runHeavy } from "./heavy-jobs.js";
import { mapLimit } from "./temp-janitor.js";

/** Makes `n` KesherAI temp folders of 3 files each (what 0.6.550 found on the PC, scaled down). */
async function fakeTemp(n: number): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-test-janitor-"));
  await mapLimit(Array.from({ length: n }, (_, i) => i), 32, async (i) => {
    const d = join(dir, `kesher-work-${i}`);
    await mkdir(d);
    await Promise.all([0, 1, 2].map((f) => writeFile(join(d, `f${f}.txt`), "x".repeat(200))));
  });
  return dir;
}

test("the janitor sweeps a big temp tree in a child process and the main event loop stays free", async () => {
  const dir = await fakeTemp(4000);
  try {
    const h = monitorEventLoopDelay({ resolution: 10 });
    h.enable();
    // `now` 3 hours ahead: everything just made counts as old.
    const r = await runHeavy({ kind: "sweepTemp", dir, now: Date.now() + 3 * 3600_000 });
    h.disable();
    assert.equal(r.removed.length, 4000);
    assert.equal((await readdir(dir)).length, 0);
    const p99 = h.percentile(99) / 1e6;
    assert.ok(p99 < 200, `event-loop delay p99 was ${p99.toFixed(0)} ms`);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("heavy jobs run one at a time and the same kind asked twice shares one run", async () => {
  const a = await mkdtemp(join(tmpdir(), "kesher-test-queue-"));
  try {
    const first = runHeavy({ kind: "sweepTemp", dir: a });
    const again = runHeavy({ kind: "sweepTemp", dir: a });
    assert.equal(first, again);
    const other = runHeavy({ kind: "diskIndex", root: a, maxMs: 2000 });
    assert.ok(heavyQueueLength() <= 2);
    await Promise.all([first, other]);
    assert.equal(heavyQueueLength(), 0);
  } finally {
    await rm(a, { recursive: true, force: true });
  }
});

test("mapLimit keeps order and never runs more than the limit", async () => {
  let live = 0;
  let peak = 0;
  const out = await mapLimit([1, 2, 3, 4, 5, 6, 7, 8], 3, async (n) => {
    peak = Math.max(peak, ++live);
    await new Promise((r) => setTimeout(r, 5));
    live--;
    return n * 2;
  });
  assert.deepEqual(out, [2, 4, 6, 8, 10, 12, 14, 16]);
  assert.ok(peak <= 3);
});

test("childExecArgv keeps only the loader flags, once each, and drops the test runner's stray values", () => {
  const fromNode26Test = ["--use-largepages=off", "--test-isolation=process", "--conditions=source", "--import=tsx", "file:///E:/x/tools/test-tmp.mjs", "--inspect-port=127.0.0.1:9229", "--import", "tsx", "--import", "file:///E:/x/tools/test-tmp.mjs", "--test-force-exit"];
  assert.deepEqual(childExecArgv(fromNode26Test), ["--conditions", "source", "--import", "tsx", "--import", "file:///E:/x/tools/test-tmp.mjs"]);
  assert.deepEqual(childExecArgv([]), []);
  assert.deepEqual(childExecArgv(["-r", "dotenv/config", "--loader", "ts-node/esm", "--import"]), ["-r", "dotenv/config", "--loader", "ts-node/esm"]);
});
