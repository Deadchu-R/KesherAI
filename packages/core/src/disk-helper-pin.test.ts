import assert from "node:assert/strict";
import { test } from "node:test";
import { PIN_MISMATCH_EXIT, pinScript, pinnedElevate } from "./disk-helper-pin.js";

const GOOD = "a".repeat(64);
const EXE = "C:\\app\\resources\\disk-scan\\kesher-disk-scan.exe";
const ARGS = ["index", "--root", "C:", "--out", "C:\\d\\c.json"];

function rig(over: { hash?: string; expected?: string; code?: number } = {}) {
  const scripts: string[] = [];
  const elevate = pinnedElevate({
    hash: async () => over.hash ?? GOOD,
    expected: async () => ("expected" in over ? over.expected : GOOD),
    run: async (s) => (scripts.push(s), over.code ?? 0),
    destDir: "C:\\Program Files\\KesherAI\\disk-scan",
  });
  return { scripts, elevate };
}

test("a swapped helper is refused before any elevated start", async () => {
  const r = rig({ hash: "b".repeat(64) });
  await assert.rejects(r.elevate(EXE, ARGS), /does not match/);
  assert.equal(r.scripts.length, 0);
});

test("the matching helper runs: copied to the protected folder, hash checked, then started", async () => {
  const r = rig();
  await r.elevate(EXE, ARGS);
  assert.equal(r.scripts.length, 1);
  assert.match(r.scripts[0]!, /Program Files\\KesherAI\\disk-scan/);
  assert.match(r.scripts[0]!, new RegExp(GOOD));
  assert.match(r.scripts[0]!, /Start-Process -FilePath \$to/);
});

test("a swap during the prompt (the elevated hash check fails) is reported", async () => {
  const r = rig({ code: PIN_MISMATCH_EXIT });
  await assert.rejects(r.elevate(EXE, ARGS), /changed while the prompt/);
});

test("another failure code is an error; an unsafe argument never becomes a script", async () => {
  await assert.rejects(rig({ code: 1 }).elevate(EXE, ARGS), /exit 1/);
  assert.throws(() => pinScript(EXE, "C:\\d", "x.exe", GOOD, ['a"b']), /unsafe/);
  assert.throws(() => pinScript(EXE, "C:\\d", "x.exe", "nothex", []), /not valid/);
});
