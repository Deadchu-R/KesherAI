import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertDiskScanPinned, diskScanPinProblem, readPinFile } from "./disk-scan-pin.js";
import { elevateChecked, unsafeOutputReason } from "./disk-mft.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** A fake exe and its record in a made-up folder. */
async function rig(record: string | undefined) {
  const dir = await mkdtemp(join(tmpdir(), "kesher-pin-"));
  const exe = join(dir, "kesher-disk-scan.exe");
  await writeFile(exe, "fake exe");
  if (record !== undefined) await writeFile(exe + ".sha256", record);
  return { dir, exe, done: () => rm(dir, { recursive: true, force: true }) };
}

test("pin: a matching hash passes, a changed file or a missing record is refused", async () => {
  const good = await rig(sha("fake exe") + "\n");
  const swapped = await rig(sha("another exe"));
  const none = await rig(undefined);
  const junk = await rig("not a hash");
  try {
    assert.equal(await diskScanPinProblem(good.exe), undefined);
    await assertDiskScanPinned(good.exe);
    await assert.rejects(assertDiskScanPinned(swapped.exe), /does not match/);
    await assert.rejects(assertDiskScanPinned(none.exe), /no SHA-256 is recorded/);
    await assert.rejects(assertDiskScanPinned(junk.exe), /no SHA-256 is recorded/);
    assert.equal(await readPinFile(join(good.dir, "missing.exe")), undefined);
  } finally {
    await Promise.all([good, swapped, none, junk].map((r) => r.done()));
  }
});

/** A fake PowerShell runner that records what would start. */
const fakeRun = () => {
  const started: { file: string; env: NodeJS.ProcessEnv }[] = [];
  const run = ((file: string, _args: string[], opts: { env: NodeJS.ProcessEnv }, cb: (e: Error | null) => void) => {
    started.push({ file, env: opts.env });
    cb(null);
  }) as never;
  return { run, started };
};

test("elevated start: a swapped or unrecorded helper is refused and nothing is started", async () => {
  const swapped = await rig(sha("another exe"));
  const none = await rig(undefined);
  try {
    for (const r of [swapped, none]) {
      const f = fakeRun();
      await assert.rejects(elevateChecked(f.run)(r.exe, ["index", "--root", "C:"]), /Not started/);
      assert.equal(f.started.length, 0);
    }
  } finally {
    await Promise.all([swapped.done(), none.done()]);
  }
});

test("elevated start: a matching helper starts with the same command line as before", async () => {
  const good = await rig(sha("fake exe"));
  try {
    const f = fakeRun();
    await elevateChecked(f.run)(good.exe, ["index", "--root", "C:", "--out", "D:\\data\\c.json"]);
    assert.equal(f.started.length, 1);
    assert.equal(f.started[0]!.file, "powershell.exe");
    assert.equal(f.started[0]!.env.KESHER_DS_EXE, good.exe);
    assert.equal(f.started[0]!.env.KESHER_DS_ARGS, '"index" "--root" "C:" "--out" "D:\\data\\c.json"');
  } finally {
    await good.done();
  }
});

test("--out before the start: a link or an existing file is refused, a missing file is fine", async () => {
  const kind = (k: "link" | "dir" | "file") => ({ isSymbolicLink: () => k === "link", isDirectory: () => k === "dir", isFile: () => k === "file" });
  const stat = (m: Record<string, "link" | "dir" | "file" | undefined>) => async (p: string) => {
    const k = m[p];
    if (!k) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    return kind(k);
  };
  assert.match((await unsafeOutputReason("d", ["d/c.json"], stat({ d: "dir", "d/c.json": "link" }), true)) ?? "", /plain file/);
  assert.match((await unsafeOutputReason("d", ["d/c.json"], stat({ d: "link" }), true)) ?? "", /plain folder/);
  assert.match((await unsafeOutputReason("d", ["d/c.json"], stat({ d: "dir", "d/c.json": "file" }), true)) ?? "", /not a new file/);
  assert.equal(await unsafeOutputReason("d", ["d/c.json"], stat({ d: "dir", "d/c.json": "file" })), undefined, "after the start a plain file is fine");
  assert.equal(await unsafeOutputReason("d", ["d/c.json"], stat({ d: "dir" }), true), undefined);
});
