import { test } from "node:test";
import assert from "node:assert/strict";
import { freeDrop, parseShadowStorage, parseSystemDisk, pushFree, readSystemDisk, FREE_HISTORY_MS } from "./disk-system.js";

const GB = 1024 ** 3;
const VSS = `vssadmin 1.1 - Volume Shadow Copy Service administrative command-line tool

Shadow Copy Storage association
   For volume: (C:)\\\\?\\Volume{abc}\\
   Shadow Copy Storage volume: (C:)\\\\?\\Volume{abc}\\
   Used Shadow Copy Storage space: 12.5 GB (1%)
   Allocated Shadow Copy Storage space: 13 GB (1%)
   Maximum Shadow Copy Storage space: 100 GB (10%)

Shadow Copy Storage association
   For volume: (D:)\\\\?\\Volume{def}\\
   Used Shadow Copy Storage space: 512 MB (0%)
   Allocated Shadow Copy Storage space: 1 GB (0%)
   Maximum Shadow Copy Storage space: UNBOUNDED (100%)
`;

test("parseShadowStorage: the first size of each association is the used one, summed", () => {
  assert.equal(parseShadowStorage(VSS), 12.5 * GB + 512 * 1024 ** 2);
  assert.equal(parseShadowStorage("No items found that satisfy the query."), null);
  assert.equal(parseShadowStorage("Used: 1,234.5 MB (1%)\n"), Math.round(1234.5 * 1024 ** 2));
  assert.equal(parseShadowStorage("Used: 2,5 GB (1%)\n"), 2.5 * GB);
});

test("parseSystemDisk: sizes, a single vhdx as an object, largest vhdx first, junk is undefined", () => {
  const one = parseSystemDisk(JSON.stringify({ pagefile: 100, hiberfil: null, memoryDmp: 5, vhdx: { path: "C:\\a\\ext4.vhdx", bytes: 9, lastWrite: "2026-12-01T00:00:00Z" }, vss: VSS }), "T");
  assert.equal(one?.pagefile, 100);
  assert.equal(one?.hiberfil, null);
  assert.equal(one?.swapfile, null);
  assert.equal(one?.vhdx.length, 1);
  assert.ok((one?.shadowStorage ?? 0) > 12 * GB);
  const many = parseSystemDisk(JSON.stringify({ vhdx: [{ path: "s", bytes: 1, lastWrite: "x" }, { path: "b", bytes: 5, lastWrite: "x" }] }));
  assert.deepEqual(many?.vhdx.map((v) => v.path), ["b", "s"]);
  assert.equal(parseSystemDisk("not json"), undefined);
});

test("readSystemDisk: only on Windows, one PowerShell call, a failure is undefined", async () => {
  assert.equal(await readSystemDisk(async () => "{}", "linux"), undefined);
  let called = "";
  const r = await readSystemDisk(async (f) => ((called = f), JSON.stringify({ pagefile: 7 })), "win32");
  assert.equal(called, "powershell.exe");
  assert.equal(r?.pagefile, 7);
  assert.equal(await readSystemDisk(async () => Promise.reject(new Error("x")), "win32"), undefined);
});

test("pushFree: one point per ~10 minutes, 48 hours kept", () => {
  const t0 = 1_000_000_000_000;
  let h = pushFree([], { at: t0, free: 5 });
  assert.equal(h.length, 1);
  assert.equal(pushFree(h, { at: t0 + 60_000, free: 4 }), h, "too soon: unchanged");
  h = pushFree(h, { at: t0 + 10 * 60_000, free: 4 });
  assert.equal(h.length, 2);
  h = pushFree(h, { at: t0 + FREE_HISTORY_MS + 20 * 60_000, free: 3 });
  assert.deepEqual(h.map((p) => p.free), [3], "older than 48 h is dropped");
});

test("freeDrop: from the highest free point to now, only when big enough", () => {
  const t = 1_000_000;
  const h = [{ at: t, free: 63 * GB }, { at: t + 600_000, free: 40 * GB }, { at: t + 1_200_000, free: 8 * GB }];
  assert.deepEqual(freeDrop(h), { since: t, bytes: 55 * GB });
  assert.equal(freeDrop([{ at: t, free: 10 * GB }, { at: t + 1, free: 10 * GB - 1000 }]), undefined);
  assert.equal(freeDrop([]), undefined);
  assert.deepEqual(freeDrop([{ at: t, free: 8 * GB }, { at: t + 1, free: 63 * GB }]), undefined, "free grew: no drop");
});
