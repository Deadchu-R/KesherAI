import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CommandMemory } from "./hub-command-memory.js";

const T0 = 1_800_000_000_000;
const MIN = 60_000;

test("an id is kept for the whole time window, across restarts", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "command-memory-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "taken.json");
  let now = T0;
  const first = new CommandMemory(file, () => now);
  assert.equal(await first.take("timed", T0 + 5 * MIN), "new");
  assert.equal(await first.take("untimed", undefined), "new");
  assert.equal(await first.take("timed", T0 + 5 * MIN), "seen");
  now = T0 + 40 * MIN;
  const again = new CommandMemory(file, () => now);
  assert.equal(await again.take("timed", T0 + 5 * MIN), "seen");
  now = T0 + 24 * 60 * MIN;
  assert.equal(await again.take("untimed", undefined), "seen");
});

test("a memory that cannot be read refuses what was sent before; one that cannot be written says so", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "command-memory-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "taken.json");
  await writeFile(file, "{cut");
  let now = T0;
  const broken = new CommandMemory(file, () => now);
  assert.equal(await broken.take("before", T0 - MIN), "old");
  assert.equal(await broken.take("after", T0), "new");
  now = T0 + MIN;
  assert.equal(await new CommandMemory(file, () => now).take("before", T0 - MIN), "old");
  const unwritable = new CommandMemory(join(file, "under-a-file.json"), () => now);
  assert.equal(await unwritable.take("x", undefined), "unsaved");
  assert.equal(await unwritable.take("x", undefined), "seen");
});
