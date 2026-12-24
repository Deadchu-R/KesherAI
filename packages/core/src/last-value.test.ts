import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lastValue } from "./last-value.js";
import { waitFor } from "./test-util.js";

test("lastValue answers with the kept value and reads again behind it", async () => {
  let n = 0;
  let clock = 0;
  let release: () => void = () => undefined;
  const get = lastValue(
    async () => {
      const mine = ++n;
      if (mine > 1) await new Promise<void>((r) => (release = r));
      return mine;
    },
    { freshMs: 10, now: () => clock },
  );
  assert.equal(await get(), 1);
  assert.equal(await get(), 1);
  assert.equal(n, 1, "a young answer starts no read");
  clock = 20;
  assert.equal(await get(), 1, "an old answer is given at once");
  assert.equal(await get(), 1);
  assert.equal(n, 2, "one background read at a time");
  release();
  await new Promise((r) => setImmediate(r));
  assert.equal(await get(), 2);
});

test("lastValue starts from the saved file, saves what it reads, and keeps the old value when a read fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-last-"));
  try {
    const file = join(dir, "v.json");
    await writeFile(file, JSON.stringify(["saved"]));
    let fail = false;
    const get = lastValue(async () => {
      if (fail) throw new Error("no");
      return ["new"];
    }, { file });
    assert.deepEqual(await get(), ["saved"]);
    await waitFor(async () => (await readFile(file, "utf8")) === '["new"]');
    fail = true;
    assert.deepEqual(await get(), ["new"]);
    assert.deepEqual(await get(), ["new"]);
    await writeFile(file, "not json");
    const broken = lastValue(async () => 7, { file });
    assert.equal(await broken(), 7);
    await waitFor(async () => (await readFile(file, "utf8")) === "7");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
