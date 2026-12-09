import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PcAlive } from "./pc-alive.js";

const T = (s: string) => Date.parse(`2026-12-09T${s}:00Z`);
const clock = (now: number, bootAt: number) => ({ now: () => now, uptimeSec: () => (now - bootAt) / 1000 });

test("a Windows restart that waited at sign-in is recorded at the next start, and survives another start", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-alive-"));
  // The night: alive until 01:28 (the file is written by the beat; here by a first start and stop-less end).
  const first = new PcAlive(dir, clock(T("01:28"), T("00:00")));
  assert.equal(await first.start(), undefined, "a first start has no downtime");
  await first.stop();
  // 08:47: the system booted at 01:31, KesherAI starts only after sign-in.
  const second = new PcAlive(dir, clock(T("08:47"), T("01:31")));
  const r = await second.start();
  assert.equal(r?.kind, "signin-wait");
  assert.equal(second.latest()?.waitedMin, 436);
  assert.equal(second.recent().length, 1);
  await second.stop();
  // A third start soon after: the short gap adds nothing, the record stays.
  const third = new PcAlive(dir, clock(T("08:52"), T("01:31")));
  assert.equal(await third.start(), undefined);
  assert.equal(third.latest()?.kind, "signin-wait");
  await third.stop();
  const file = JSON.parse(await readFile(join(dir, "pc-alive.json"), "utf8")) as { records: unknown[] };
  assert.equal(file.records.length, 1);
});

test("closing on purpose says closed; a damaged file is a first start", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-alive-"));
  const a = new PcAlive(dir, clock(T("20:00"), T("06:00")));
  await a.start();
  await a.stop();
  const b = new PcAlive(dir, clock(T("23:00"), T("06:00")));
  assert.equal((await b.start())?.kind, "closed");
  await b.stop();
  await writeFile(join(dir, "pc-alive.json"), "{not json");
  const c = new PcAlive(dir, clock(T("23:30"), T("06:00")));
  assert.equal(await c.start(), undefined);
  await c.stop();
});
