import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { exportUnityTerrain, exportUnrealLandscape, pickSize, quantize16, resample, UNREAL_RANGE_AT_100, UNREAL_SIZES } from "./terrain-export.js";

/** A ramp rising along x from 0 to `top` meters, `n × n` samples. */
function ramp(n: number, top: number): number[][] {
  return Array.from({ length: n }, () => Array.from({ length: n }, (_, x) => (x / (n - 1)) * top));
}

test("pickSize takes the smallest size that holds the grid", () => {
  assert.equal(pickSize(UNREAL_SIZES, 100), 127);
  assert.equal(pickSize(UNREAL_SIZES, 127), 127);
  assert.equal(pickSize(UNREAL_SIZES, 128), 253);
  assert.equal(pickSize(UNREAL_SIZES, 99999), 8129);
});

test("resample keeps corners and [y][x] order", () => {
  const out = resample([[0, 1], [2, 3]], 3);
  assert.deepEqual([...out], [0, 0.5, 1, 1, 1.5, 2, 2, 2.5, 3]);
});

test("quantize16 uses the full 16-bit range, no 8-bit terracing", () => {
  const v = quantize16(Array.from({ length: 1001 }, (_, i) => i / 1000), 0, 1);
  assert.equal(v[0], 0);
  assert.equal(v[1000], 65535);
  assert.equal(new Set(v).size, 1001); // 1001 distinct steps, far more than 256
});

test("Unreal export: PNG is 16-bit grey at the chosen size, Z scale hits the target height", () => {
  const t = exportUnrealLandscape(ramp(100, 50), { heightMeters: 256 });
  assert.equal(t.size, 127);
  assert.equal(t.scale.z, 50);
  assert.equal(t.r16.length, 127 * 127 * 2);
  // 65535 at Z scale z spans 512 m * z / 100 = 256 m.
  assert.equal((UNREAL_RANGE_AT_100 * t.scale.z) / 100, 256);
  const png = t.png;
  assert.equal(png.readUInt32BE(16), 127);
  assert.equal(png.readUInt32BE(20), 127);
  assert.equal(png[24], 16);
  assert.equal(png[25], 0);
  const idatLen = png.readUInt32BE(33);
  assert.equal(png.toString("latin1", 37, 41), "IDAT");
  const rows = inflateSync(png.subarray(41, 41 + idatLen));
  assert.equal(rows.length, 127 * (127 * 2 + 1));
  // Row 0, last x: the ramp's top 50 m of 256 m; big-endian in PNG, little-endian in .r16.
  const last = rows.readUInt16BE(1 + 126 * 2);
  assert.equal(last, Math.round((50 / 256) * 65535));
  assert.equal(t.r16.readUInt16LE(126 * 2), last);
});

test("Unity export: 2^n+1 raw, terrain height is the target, importer uses SetHeightsDelayLOD + SyncHeightmap", () => {
  const t = exportUnityTerrain(ramp(60, 30), { heightMeters: 40, metersPerVertex: 2 });
  assert.equal(t.size, 65);
  assert.equal(t.raw.length, 65 * 65 * 2);
  assert.deepEqual(t.terrainSize, { x: 128, y: 40, z: 128 });
  assert.match(t.importer, /SetHeightsDelayLOD\(0, 0, heights\)/);
  assert.match(t.importer, /SyncHeightmap\(\)/);
  assert.match(t.importer, /heights\[y, x\]/);
  assert.match(t.importer, /const int Resolution = 65;/);
  assert.throws(() => exportUnityTerrain(ramp(4, 1), { size: 100 }));
});
