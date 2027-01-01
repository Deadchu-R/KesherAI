import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildIndexMft } from "./disk-mft.js";
import { EXIT_HASH_MISMATCH, pinnedElevate, pinnedStartScript, unsafeOutReason, type RunProgram } from "./disk-task.js";

const env = { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows" };
const sha = "ab".repeat(32);
const source = "C:\\Program Files\\App\\resources\\disk-scan\\kesher-disk-scan.exe";
const args = (out: string) => ["index", "--root", "C:", "--out", out, "--watch-minutes", "0"];
const decode = (script: string) => script.match(/FromBase64String\('([^']+)'\)/g)!.map((m) => Buffer.from(/'([^']+)'/.exec(m)![1]!, "base64").toString("utf16le"));

/** A fake that records the elevated script it was asked to run. */
const rig = (code = 0) => {
  const seen: string[] = [];
  const run: RunProgram = async (_f, _a, e) => {
    seen.push(e?.KESHER_DS_SCRIPT ?? "");
    return { code, out: "" };
  };
  return { seen, run };
};

test("pinned start: a matching record runs only the checked Program Files copy", async () => {
  const r = rig();
  await pinnedElevate({ sha256: sha, env, run: r.run })(source, args("D:\\data\\disk-mft\\c.json"));
  const script = r.seen[0]!;
  assert.ok(script.includes(`if ($hash -ne '${sha}') { exit ${EXIT_HASH_MISMATCH} }`));
  assert.ok(script.includes("Start-Process -FilePath $exe"), "starts the pinned copy");
  assert.ok(!script.includes("Start-Process -FilePath $src"), "never the app's copy");
  assert.ok(decode(script).includes("D:\\data\\disk-mft\\c.json"));
});

test("pinned start: a checksum mismatch in the elevated step refuses", async () => {
  await assert.rejects(pinnedElevate({ sha256: sha, env, run: rig(EXIT_HASH_MISMATCH).run })(source, args("D:\\d\\c.json")), /checksum/);
});

test("pinned start: a missing or bad record never reaches the prompt", async () => {
  const r = rig();
  for (const bad of ["", "xyz", "AB".repeat(32)]) await assert.rejects(pinnedElevate({ sha256: bad, env, run: r.run })(source, args("D:\\d\\c.json")), /no checksum/);
  assert.equal(r.seen.length, 0);
  assert.throws(() => pinnedStartScript(source, "", []), /no checksum/);
});

test("pinned start: an --out in a swap location is refused before the prompt", async () => {
  const r = rig();
  const go = (out: string) => pinnedElevate({ sha256: sha, env, run: r.run })(source, args(out));
  await assert.rejects(go("relative\\c.json"), /absolute/);
  await assert.rejects(go("D:\\d\\..\\..\\c.json"), /absolute/);
  await assert.rejects(go("D:\\d\\notes.txt"), /name/);
  await assert.rejects(go("C:\\Program Files\\App\\resources\\disk-scan\\c.json"), /scanner lives/);
  await assert.rejects(go("C:\\Program Files\\KesherAI\\disk-scan\\out\\c.json"), /scanner lives/);
  assert.equal(r.seen.length, 0);
  assert.equal(unsafeOutReason("D:\\data\\disk-mft\\c.json", source, env), undefined);
});

test("buildIndexMft: without a build record the default start refuses and the walker is used", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-pin-"));
  try {
    assert.equal(await buildIndexMft("C:\\", { binary: "x.exe", dir, pollMs: 5, stopWaitMs: 0, maxWaitMs: 50 }), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
