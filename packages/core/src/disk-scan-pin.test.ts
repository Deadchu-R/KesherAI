import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { DiskScanPinError, pinDiskScanner } from "./disk-scan-pin.js";
import { buildIndexMft } from "./disk-mft.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "kesher-pin-"));
  const src = join(root, "res");
  await mkdir(src);
  const exe = join(src, "kesher-disk-scan.exe");
  await writeFile(exe, "shipped");
  return { root, exe, protectedDir: join(root, "protected") };
}

test("the shipped helper passes and the checked copy is returned", async () => {
  const t = await setup();
  try {
    const out = await pinDiskScanner(t.exe, { sha256: sha("shipped"), protectedDir: t.protectedDir });
    assert.equal(out, join(t.protectedDir, "kesher-disk-scan.exe"));
    assert.equal(await readFile(out, "utf8"), "shipped");
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("a swapped helper is refused and no copy is left", async () => {
  const t = await setup();
  try {
    await writeFile(t.exe, "evil");
    await assert.rejects(pinDiskScanner(t.exe, { sha256: sha("shipped"), protectedDir: t.protectedDir }), DiskScanPinError);
    assert.equal(existsSync(join(t.protectedDir, "kesher-disk-scan.exe")), false);
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("a missing or invalid shipped hash refuses", async () => {
  const t = await setup();
  try {
    await assert.rejects(pinDiskScanner(t.exe, { sha256: "", protectedDir: t.protectedDir }), DiskScanPinError);
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});

test("buildIndexMft never elevates a swapped helper, and starts the checked copy otherwise", async () => {
  const t = await setup();
  try {
    const started: string[] = [];
    const elevate = async (exe: string) => {
      started.push(exe);
      throw new Error("declined"); // no real prompt, no real helper
    };
    const base = { binary: t.exe, dir: join(t.root, "data"), stopWaitMs: 0, elevate };
    await writeFile(t.exe, "evil");
    assert.equal(await buildIndexMft("C:\\", { ...base, pin: { sha256: sha("shipped"), protectedDir: t.protectedDir } }), undefined);
    assert.deepEqual(started, []);
    await writeFile(t.exe, "shipped");
    await buildIndexMft("C:\\", { ...base, pin: { sha256: sha("shipped"), protectedDir: t.protectedDir } });
    assert.deepEqual(started, [join(t.protectedDir, "kesher-disk-scan.exe")]);
  } finally {
    await rm(t.root, { recursive: true, force: true });
  }
});
