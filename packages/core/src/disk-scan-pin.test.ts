import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adminScanDir, launchPinned, pinnedOutDir, pinScript, readRecordedHash, type RunElevated } from "./disk-scan-pin.js";
import { buildIndexMft } from "./disk-mft.js";

const hex = (s: string) => createHash("sha256").update(s).digest("hex");
const env = { ProgramFiles: "C:\\Program Files" };

/** A fake helper file with its recorded hash beside it, in a temp folder. */
async function fake(content: string, recorded: string): Promise<{ dir: string; exe: string }> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-pin-"));
  const exe = join(dir, "kesher-disk-scan.exe");
  await writeFile(exe, content);
  await writeFile(exe + ".sha256", `${recorded}  kesher-disk-scan.exe\n`);
  return { dir, exe };
}

test("disk-scan-pin: the recorded hash is read from beside the helper, only when it is a SHA-256", async () => {
  assert.equal(await readRecordedHash("a.exe", async () => `${"AB".repeat(32)}  a.exe`), "ab".repeat(32));
  assert.equal(await readRecordedHash("a.exe", async () => "nothex"), undefined);
  assert.equal(await readRecordedHash("a.exe", async () => Promise.reject(new Error("missing"))), undefined);
});

test("disk-scan-pin: a swapped helper is refused before any elevation", async () => {
  const { dir, exe } = await fake("evil", hex("good"));
  try {
    let runs = 0;
    const run: RunElevated = async () => void runs++;
    await assert.rejects(launchPinned({ binary: exe, letter: "C", run, env }), /does not match/);
    assert.equal(runs, 0);
    const none = join(dir, "other.exe");
    await writeFile(none, "x");
    await assert.rejects(launchPinned({ binary: none, letter: "C", run, env }), /no recorded/);
    assert.equal(runs, 0, "no recorded hash: refused too");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("disk-scan-pin: the elevated script copies, checks the copy's hash and runs the pinned copy with --out in the protected folder", async () => {
  const { dir, exe } = await fake("good", hex("good"));
  try {
    const seen: string[][] = [];
    const out = await launchPinned({ binary: exe, letter: "C", watchMinutes: 30, stopWaitMs: 0, env, run: async (f, a) => void seen.push([f, ...a]) });
    assert.equal(out.outDir, pinnedOutDir(env));
    assert.equal(seen.length, 1);
    const script = Buffer.from(/'([A-Za-z0-9+/=]+)'; exit/.exec(seen[0]!.join(" "))![1]!, "base64").toString("utf16le");
    assert.ok(script.indexOf("Copy-Item") < script.indexOf("Get-FileHash"), "the copy is hashed, not the source");
    assert.ok(script.indexOf("Get-FileHash") < script.indexOf("Start-Process"), "hash first, then start");
    assert.ok(script.includes(`-FilePath $exe`), "the pinned copy runs");
    assert.ok(script.includes(`--out "C:\\Program Files\\KesherAI\\disk-scan\\out\\c.json" --watch-minutes 30`));
    assert.ok(script.includes(hex("good")));
    assert.ok(script.startsWith("$ErrorActionPreference"));
    assert.ok(script.includes(adminScanDir(env)));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("disk-scan-pin: a value with a line break cannot enter the script", () => {
  assert.throws(() => pinScript({ source: "a\nb", sha256: hex("x"), letter: "C", watchMinutes: 0, stopWaitSeconds: 0, env }), /unsafe/);
  assert.ok(pinScript({ source: "C:\\it's\\a.exe", sha256: hex("x"), letter: "C", watchMinutes: 0, stopWaitSeconds: 0, env }).includes("'C:\\it''s\\a.exe'"));
});

test("disk-mft: without the recorded hash the real path never elevates and falls back to the walker", async () => {
  const { dir, exe } = await fake("evil", hex("good"));
  try {
    let runs = 0;
    const idx = await buildIndexMft("C:\\", { binary: exe, dir, env, runElevated: async () => void runs++, pollMs: 5 });
    assert.equal(idx, undefined);
    assert.equal(runs, 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
