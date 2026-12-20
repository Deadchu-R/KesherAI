import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildMesh, ensureGeoMeshy, exportRound, runModelLoop } from "./model-code.js";

const TABLE = (h: number): string =>
  `function build(api){ const top = api.move(api.box(2,0.2,1),0,${h},0); const leg = api.move(api.cylinder(0.1,${h},8),0.8,${h / 2},0.3); return api.merge(top, leg, api.move(api.sphere(0.2,8),0,${h + 0.3},0)); }`;

test("the loop iterates until the checks pass, then exports a valid GLB", async () => {
  const codes = [TABLE(0.5), "function build(){ return 5 }", TABLE(1)];
  const rounds = await runModelLoop({
    propose: async () => codes.shift(),
    checks: [{ metric: "height", min: 1.2, max: 1.6 }, { metric: "width", min: 1.9 }],
  });
  assert.equal(rounds.length, 3);
  assert.ok(rounds[1]?.error);
  assert.equal(rounds[0]?.measurement?.ok, false);
  assert.equal(rounds[2]?.measurement?.ok, true);
  assert.equal(rounds[2]?.sheet?.subarray(1, 4).toString(), "PNG");
  const dir = mkdtempSync(join(tmpdir(), "mc-"));
  const files = await exportRound(dir, "table", rounds[2]!);
  const glb = readFileSync(files[0]!);
  assert.equal(glb.subarray(0, 4).toString(), "glTF");
  assert.equal(glb.readUInt32LE(8), glb.length);
  assert.ok(files.every((f) => existsSync(f)));
});

test("code that loops forever or returns junk is refused", () => {
  assert.throws(() => buildMesh("function build(){ while(true){} }"));
  assert.throws(() => buildMesh("function build(){ return {positions:[0,0,0],indices:[0,1,2]} }"));
});

test("GeoMeshy installs only on first use, never while a game runs", async () => {
  const dir = mkdtempSync(join(tmpdir(), "gm-"));
  const calls: string[] = [];
  const run = async (c: string): Promise<void> => void calls.push(c);
  assert.equal(await ensureGeoMeshy({ dir, gameActive: true, run }), "blocked");
  assert.equal(calls.length, 0);
  assert.equal(await ensureGeoMeshy({ dir, gameActive: false, run }), "installed");
  assert.equal(calls.length, 2);
  assert.equal(await ensureGeoMeshy({ dir, gameActive: false, run }), "ready");
  assert.equal(calls.length, 2);
});
