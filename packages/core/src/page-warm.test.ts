import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { warmFile } from "./page-warm.js";

/** A temp file of `bytes` bytes. */
async function temp(bytes: number): Promise<{ path: string; done: () => Promise<void> }> {
  const dir = await mkdtemp(join(tmpdir(), "warm-"));
  const path = join(dir, "m.gguf");
  await writeFile(path, Buffer.alloc(bytes, 1));
  return { path, done: () => rm(dir, { recursive: true, force: true }) };
}
const MB = 1024 * 1024;

test("reads the whole file when there is room", async () => {
  const f = await temp(40 * MB);
  try {
    assert.deepEqual(await warmFile(f.path, { freeBytes: () => 10 * 1024 ** 3 }), { bytes: 40 * MB });
  } finally { await f.done(); }
});

test("reads only what fits beside the headroom, and nothing when there is no room", async () => {
  const f = await temp(40 * MB);
  try {
    const part = await warmFile(f.path, { freeBytes: () => 20 * MB + 100, headroom: 100 });
    assert.equal(part.stopped, "low-ram");
    assert.ok(part.bytes > 0 && part.bytes <= 20 * MB);
    assert.deepEqual(await warmFile(f.path, { freeBytes: () => 1000, headroom: 5000 }), { bytes: 0, stopped: "low-ram" });
  } finally { await f.done(); }
});

test("stops when aborted and reports an unreadable file", async () => {
  const f = await temp(40 * MB);
  try {
    const ac = new AbortController();
    ac.abort();
    assert.deepEqual(await warmFile(f.path, { signal: ac.signal, freeBytes: () => 10 * 1024 ** 3 }), { bytes: 0, stopped: "aborted" });
    assert.deepEqual(await warmFile(join(f.path, "nope"), {}), { bytes: 0, stopped: "unreadable" });
  } finally { await f.done(); }
});
