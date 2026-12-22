import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser module (no types)
import { packProject, unpackProject, PROJECT_LIMITS } from "../../../plugins/sound-editor/ui/project.js";

const ramp = (n: number, k = 1) => Float32Array.from({ length: n }, (_, i) => Math.fround((i / n) * k - k / 2));

test("a project round-trips: sound, tracks with effects and curves, master bus", () => {
  const samples = [ramp(50), ramp(50, 0.5)];
  const src = [ramp(50, 2), ramp(50, 3)];
  const same = [ramp(10)];
  const p = {
    name: "song.wav", rate: 48000, chans: [ramp(100), ramp(100, 0.3)], master: 0.8, limitOn: true, ceilingDb: -3, releaseMs: 200, busWidth: 1.5, busChorus: 0.25,
    busAuto: { master: [{ t: 0, v: 100 }, { t: 90, v: 40, e: "ease" }] },
    layers: [
      { id: 3, name: "Synth", samples, src, fx: ["gate", "chorus"], at: 12, muted: true, solo: false, gain: 1.2, pan: -0.4, auto: { vol: [{ t: 0, v: 100 }] } },
      { id: 7, name: "בס", samples: same, src: same, fx: [], at: 0, muted: false, solo: true },
    ],
  };
  const bytes = packProject(p);
  const q = unpackProject(bytes);
  assert.equal(q.name, "song.wav");
  assert.equal(q.rate, 48000);
  assert.deepEqual([q.master, q.limitOn, q.ceilingDb, q.releaseMs, q.busWidth, q.busChorus], [0.8, true, -3, 200, 1.5, 0.25]);
  assert.deepEqual(q.busAuto, p.busAuto);
  assert.deepEqual(q.chans.map((c: Float32Array) => Array.from(c)), p.chans.map((c) => Array.from(c)));
  assert.equal(q.layers.length, 2);
  const [a, b] = q.layers;
  assert.deepEqual([a.id, a.name, a.at, a.muted, a.solo, a.gain, a.pan, a.fx], [3, "Synth", 12, true, false, 1.2, -0.4, ["gate", "chorus"]]);
  assert.deepEqual(a.auto, { vol: [{ t: 0, v: 100 }] });
  assert.deepEqual(Array.from(a.samples[1]), Array.from(samples[1]!));
  assert.deepEqual(Array.from(a.src[0]), Array.from(src[0]!));
  assert.equal(b.name, "בס");
  assert.equal(b.src, b.samples); // saved once
  assert.equal(b.solo, true);
  assert.equal(b.auto, undefined);
});

test("an empty project and a project read from an offset view both work", () => {
  const q = unpackProject(packProject({ name: "", rate: 44100, chans: [], layers: [] }));
  assert.deepEqual([q.chans.length, q.layers.length, q.name, q.master], [0, 0, "sound", 1]);
  const bytes = packProject({ name: "x", rate: 44100, chans: [ramp(8)], layers: [] });
  const padded = new Uint8Array(bytes.length + 5);
  padded.set(bytes, 5);
  assert.deepEqual(Array.from(unpackProject(padded.subarray(5)).chans[0]), Array.from(ramp(8)));
});

test("bad files are refused with a plain message and no big allocation", () => {
  const good = packProject({ name: "x", rate: 44100, chans: [ramp(100)], layers: [{ id: 1, name: "t", samples: [ramp(20)], at: 0 }] });
  assert.throws(() => unpackProject(new Uint8Array(3)), /Not a sound project/);
  assert.throws(() => unpackProject(new TextEncoder().encode("RIFFxxxxxxxxxxxxxxxx")), /Not a sound project/);
  assert.throws(() => unpackProject(good.subarray(0, good.length - 7)), /damaged/); // cut short
  assert.throws(() => unpackProject("nope" as never), /Not a sound project/);
  const lie = (patch: (h: Record<string, unknown>) => void) => {
    const dv = new DataView(good.buffer, good.byteOffset), hl = dv.getUint32(6, true);
    const h = JSON.parse(new TextDecoder().decode(good.subarray(10, 10 + hl)));
    patch(h);
    const j = new TextEncoder().encode(JSON.stringify(h)), out = new Uint8Array(10 + j.length + (good.length - 10 - hl));
    out.set(good.subarray(0, 6)); new DataView(out.buffer).setUint32(6, j.length, true); out.set(j, 10); out.set(good.subarray(10 + hl), 10 + j.length);
    return out;
  };
  assert.throws(() => unpackProject(lie((h) => { h.length = 2 ** 30; })), /damaged/); // declares far more than there is
  assert.throws(() => unpackProject(lie((h) => { h.v = 2; })), /damaged/);
  assert.throws(() => unpackProject(lie((h) => { h.layers = new Array(PROJECT_LIMITS.tracks + 1).fill({ channels: 0, length: 0 }); })), /damaged/);
  assert.throws(() => unpackProject(lie((h) => { h.layers = [null]; })), /damaged/);
  const hugeHeader = good.slice();
  new DataView(hugeHeader.buffer).setUint32(6, 0x7fffffff, true);
  assert.throws(() => unpackProject(hugeHeader), /damaged/);
  const notJson = good.slice();
  notJson[12] = 0x01;
  assert.throws(() => unpackProject(notJson), /damaged/);
});

test("values from a file are clamped and channels are capped", () => {
  const q = unpackProject(packProject({ name: "n".repeat(500), rate: 5, chans: [ramp(4)], master: 99, ceilingDb: 5, releaseMs: 9000, busWidth: -2, busChorus: 9, layers: [{ id: 1, name: "t", samples: [ramp(4), ramp(4), ramp(4)], at: -9, gain: 50, pan: 7, fx: new Array(100).fill("x".repeat(99)) }] }));
  assert.equal(q.name.length, 120);
  assert.equal(q.rate, 8000);
  assert.deepEqual([q.master, q.ceilingDb, q.releaseMs, q.busWidth, q.busChorus], [4, 0, 500, 0, 1]);
  const l = q.layers[0];
  assert.equal(q.layers.length, 1);
  assert.deepEqual([l.samples.length, l.at, l.gain, l.pan, l.fx.length, l.fx[0].length], [PROJECT_LIMITS.channels, 0, 4, 1, 32, 40]);
});
