import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildIndexMft, type Elevate } from "./disk-mft.js";
import { pinnedScanScript, planPinnedStart, readRecordedHash, isInside } from "./disk-scan-pin.js";

const H = "a".repeat(64);
const res = join("R", "resources");
const exe = join(res, "disk-scan", "kesher-disk-scan.exe");

test("an exe outside resources starts as given (development build)", async () => {
  const plan = await planPinnedStart("T:\\repo\\kesher-disk-scan.exe", ["index"], { resources: res });
  assert.deepEqual(plan, { exe: "T:\\repo\\kesher-disk-scan.exe", args: ["index"] });
});

test("a packed exe with a different hash is refused", async () => {
  const plan = await planPinnedStart(exe, ["index"], { resources: res, readHash: async () => H, hashOf: async () => "b".repeat(64) });
  assert.ok("refused" in plan);
});

test("a packed exe without a recorded hash is refused", async () => {
  const plan = await planPinnedStart(exe, ["index"], { resources: res, readHash: async () => undefined, hashOf: async () => H });
  assert.ok("refused" in plan);
});

test("a matching packed exe runs through the pinned script", async () => {
  const plan = await planPinnedStart(exe, ["index", "--out", "D:\\k\\c.json"], { resources: res, adminDir: "P:\\Program Files\\KesherAI\\disk-scan", readHash: async () => H, hashOf: async () => H });
  assert.ok(!("refused" in plan));
  if ("refused" in plan) return;
  assert.equal(plan.exe, "powershell.exe");
  const script = Buffer.from(plan.args[plan.args.length - 1], "base64").toString("utf16le");
  assert.match(script, /Program Files\\KesherAI\\disk-scan/);
  assert.ok(script.includes(H));
  assert.match(script, /Get-FileHash/);
});

test("the script quotes paths and rejects a bad hash", () => {
  assert.match(pinnedScanScript("C:\\o'k\\a.exe", "P:\\d", H, ["--out", "D:\\x.json"]), /o''k/);
  assert.throws(() => pinnedScanScript("a", "b", "zz", []));
});

test("readRecordedHash reads a hex line and ignores junk", async () => {
  assert.equal(await readRecordedHash(exe, async () => `${H.toUpperCase()}\n`), H);
  assert.equal(await readRecordedHash(exe, async () => "nope"), undefined);
  assert.equal(await readRecordedHash(exe, async () => Promise.reject(new Error("x"))), undefined);
});

test("isInside", () => {
  assert.ok(isInside(join(res, "disk-scan"), exe));
  assert.ok(!isInside(join(res, "disk-scan"), join(res, "other", "a.exe")));
});

test("a swapped exe is refused before any prompt", async () => {
  const dir = await mkdtemp(join(tmpdir(), "pin-"));
  try {
    let prompted = false;
    const elevate: Elevate = async () => {
      prompted = true;
    };
    let why = "";
    const idx = await buildIndexMft("C:\\", { binary: exe, dir, elevate, stopWaitMs: 0, onRefuse: (r) => (why = r), pin: { resources: res, readHash: async () => H, hashOf: async () => "c".repeat(64) } });
    assert.equal(idx, undefined);
    assert.equal(prompted, false);
    assert.match(why, /hash/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
