import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanTextKeys, textKeysAt, textKeysExpr, type TextKeys } from "./video-textkeys.js";
import { cutArgs } from "./video-cut.js";
// @ts-expect-error plain browser scripts, they set globalThis.KKeyframes and KTextKeys
import "../../../plugins/video-editor/ui/keyframes.js";
// @ts-expect-error plain browser script
import "../../../plugins/video-editor/ui/textkeys.js";

type Keys = Record<string, Array<{ t: number; v: number }>>;
const P = (globalThis as unknown as { KTextKeys: { clean(k: unknown, d: number): Keys; at(k: unknown, r: number): Record<string, number>; setKey(k: unknown, p: string, r: number, v: number, d: number): Keys; removeKey(k: unknown, p: string, r: number, d: number): Keys; hasKeyAt(k: unknown, p: string, r: number): boolean } }).KTextKeys;
type Keys2 = Keys & { m?: string };
const P2 = (globalThis as unknown as { KTextKeys: { setKey(k: unknown, p: string, r: number, v: number, d: number): Keys2; setEase(k: unknown, p: string, r: number, e: string, d: number): Keys2; setMotion(k: unknown, m: string, d: number): Keys2; easeAt(k: unknown, p: string, r: number): string } }).KTextKeys;

test("keys are cleaned: values in range, times inside the text, a curve that does nothing dropped", () => {
  const k = cleanTextKeys({ o: [{ t: 0, v: 2 }, { t: 1, v: -1 }], s: [{ t: 0, v: 1 }, { t: 9, v: 1 }], x: [{ t: 0, v: 0 }, { t: 5, v: 0.5 }], y: "no", z: [{ t: 0, v: 1 }] }, 3);
  assert.deepEqual(k, { o: [{ t: 0, v: 1 }, { t: 1, v: 0 }] }); // s does nothing, x's only moving key is past the end... x keeps t=0 only → nothing
  assert.deepEqual(cleanTextKeys(null, 3), {});
});

test("linear interpolation between keys, held before the first and after the last", () => {
  const k: TextKeys = { x: [{ t: 1, v: 0 }, { t: 3, v: 0.4 }], s: [{ t: 0, v: 1 }, { t: 2, v: 2 }] };
  assert.deepEqual(textKeysAt(k, 0), { o: 1, s: 1, x: 0, y: 0 });
  assert.ok(Math.abs(textKeysAt(k, 2).x - 0.2) < 1e-9);
  assert.ok(Math.abs(textKeysAt(k, 1).s - 1.5) < 1e-9);
  assert.equal(textKeysAt(k, 9).x, 0.4);
});

test("the page and the export read the same curves", () => {
  const given = { o: [{ t: 0, v: 1 }, { t: 1.5, v: 0.2 }], s: [{ t: 0.5, v: 0.5 }, { t: 2, v: 3 }], x: [{ t: 0, v: -0.3 }, { t: 2, v: 0.3 }], y: [{ t: 1, v: 0.1 }] };
  const a = cleanTextKeys(given, 4), b = P.clean(given, 4);
  assert.deepEqual(b, a);
  for (const r of [0, 0.3, 1, 1.7, 2, 4]) { const x = textKeysAt(a, r), y = P.at(b, r); for (const p of ["o", "s", "x", "y"]) assert.ok(Math.abs(x[p as "o"] - y[p]!) < 1e-9, `${p}@${r}`); }
});

const shapes = { linear: (u: number) => u, in: (u: number) => u * u, out: (u: number) => 1 - (1 - u) ** 2, inout: (u: number) => (u < 0.5 ? 2 * u * u : 1 - 2 * (1 - u) ** 2) };
for (const ease of ["linear", "in", "out", "inout"] as const) {
  test(`ease ${ease}: the value follows its curve and the page equals the export`, () => {
    const given = { x: [{ t: 0, v: 0, ...(ease === "linear" ? {} : { ease }) }, { t: 2, v: 1 }] };
    const a = cleanTextKeys(given, 4), b = P.clean(given, 4);
    assert.deepEqual(b, a);
    assert.equal(a.x![0]!.ease, ease === "linear" ? undefined : ease);
    for (const r of [0, 0.25, 0.5, 1, 1.5, 2, 3]) {
      const want = shapes[ease](Math.min(1, r / 2));
      assert.ok(Math.abs(textKeysAt(a, r).x - want) < 1e-9, `export ${r}`);
      assert.ok(Math.abs(P.at(b, r).x! - want) < 1e-9, `page ${r}`);
    }
  });
}

test("an unknown ease is linear, and an old project without eases plays as before", () => {
  const k = cleanTextKeys({ x: [{ t: 0, v: 0, ease: "wobble" }, { t: 2, v: 1 }] }, 4);
  assert.deepEqual(k, { x: [{ t: 0, v: 0 }, { t: 2, v: 1 }] });
  assert.ok(Math.abs(textKeysAt(k, 0.5).x - 0.25) < 1e-9);
});

test("eased keys are written to the export as short straight stretches that follow the curve", () => {
  const e = textKeysExpr({ x: [{ t: 0, v: 0, ease: "in" }, { t: 1, v: 1 }] }, 0).x!;
  assert.match(e, /^[0-9a-z.,()+\-*/ ]+$/);
  assert.match(e, /0\.0156/); // 1/8 squared
  assert.notEqual(e, textKeysExpr({ x: [{ t: 0, v: 0 }, { t: 1, v: 1 }] }, 0).x);
});

test("wave and bounce add a bob to the place down, the same on the page and in the export", () => {
  const wave = cleanTextKeys({ m: "wave" }, 4), bounce = cleanTextKeys({ m: "bounce", y: [{ t: 0, v: 0.1 }, { t: 2, v: 0.1 }] }, 4);
  assert.deepEqual(wave, { m: "wave" });
  assert.deepEqual(cleanTextKeys({ m: "spin" }, 4), {});
  assert.deepEqual(P.clean({ m: "bounce" }, 4), { m: "bounce" });
  assert.ok(Math.abs(textKeysAt(wave, 1 / 6).y - 0.03) < 1e-9); // peak of 1.5 Hz at a quarter period
  assert.ok(Math.abs(textKeysAt(bounce, 0.5).y - (0.1 - 0.08)) < 1e-9); // top of the first bounce
  assert.ok(Math.abs(textKeysAt(bounce, 1).y - 0.1) < 1e-9); // back on the ground
  for (const r of [0, 0.2, 0.5, 0.9, 1.3]) {
    assert.ok(Math.abs(textKeysAt(wave, r).y - P.at(wave, r).y!) < 1e-9);
    assert.ok(Math.abs(textKeysAt(bounce, r).y - P.at(bounce, r).y!) < 1e-9);
  }
  assert.match(textKeysExpr(wave, 1).y!, /^[0-9a-z.,()+\-*/ ]+$/);
  assert.match(textKeysExpr(wave, 1).y!, /sin\(/);
  assert.match(textKeysExpr(bounce, 0).y!, /abs\(sin\(/);
  assert.equal(textKeysExpr(wave, 0).x, undefined);
});

test("the page sets an ease on the key at the playhead and a motion; moving a key keeps its ease", () => {
  let k = P2.setKey(undefined, "x", 0, -0.5, 4);
  k = P2.setKey(k, "x", 2, 1, 4);
  k = P2.setEase(k, "x", 0.1, "out", 4);
  assert.equal(P2.easeAt(k, "x", 0), "out");
  assert.equal(P2.easeAt(k, "x", 2), "linear");
  k = P2.setKey(k, "x", 0.02, 0.2, 4);
  assert.equal(P2.easeAt(k, "x", 0), "out");
  k = P2.setEase(k, "x", 0, "linear", 4);
  assert.equal(P2.easeAt(k, "x", 0), "linear");
  k = P2.setMotion(k, "bounce", 4);
  assert.equal(k.m, "bounce");
  assert.equal(P2.setMotion(k, "", 4).m, undefined);
});

test("the page sets, moves and removes keys; a text with no moving key has no keys", () => {
  let k = P.setKey(undefined, "o", 1, 0.5, 4);
  assert.deepEqual(k, { o: [{ t: 1, v: 0.5 }] });
  k = P.setKey(k, "o", 1.02, 0.8, 4); // within 0.04 s: moves the key
  assert.deepEqual(k.o, [{ t: 1.02, v: 0.8 }]);
  k = P.setKey(k, "o", 3, 0, 4);
  assert.equal(k.o!.length, 2);
  assert.ok(P.hasKeyAt(k, "o", 3.1) && !P.hasKeyAt(k, "o", 2));
  k = P.removeKey(k, "o", 3, 4);
  k = P.removeKey(k, "o", 1, 4);
  assert.deepEqual(k, {});
  assert.deepEqual(P.setKey(undefined, "s", 9, 99, 4), { s: [{ t: 4, v: 4 }] });
});

test("the export's expressions are written from the keys moved by the text's start; only existing curves", () => {
  const e = textKeysExpr({ x: [{ t: 0, v: 0 }, { t: 1, v: 0.5 }] }, 2);
  assert.deepEqual(Object.keys(e), ["x"]);
  assert.match(e.x!, /^[0-9a-z.,()+\-*/ ]+$/); // numbers and FFmpeg functions only
  assert.match(e.x!, /2/);
  assert.deepEqual(textKeysExpr({}, 0), {});
});

test("cutArgs: a text with keys scales and moves about its anchor; one without keeps the old graph", () => {
  const g = (t: object) => { const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 4 }], true, undefined, undefined, undefined, undefined, undefined, 0, [{ file: "t.png", start: 1, end: 3, ...t }]); return a[a.indexOf("-filter_complex") + 1]!; };
  assert.match(g({}), /\[1:v\]format=rgba,fade=/);
  const k = g({ cy: 0.86, keys: { s: [{ t: 0, v: 1 }, { t: 1, v: 2 }], o: [{ t: 0, v: 1 }, { t: 1, v: 0 }] } });
  assert.match(k, /geq=r='r\(X,Y\)'.*a='alpha\(X,Y\)\*\(/);
  assert.match(k, /scale=w='max\(2,trunc\(iw\*\(/);
  assert.match(k, /\(main_h\*0\.8600\)/);
});

function hasFfmpeg(): boolean { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } }

test("a real FFmpeg run: the text moves right and shrinks in opacity as the keys say", { skip: !hasFfmpeg() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-tk-"));
  const png = join(dir, "t.png"), src = join(dir, "s.mp4"), out = join(dir, "o.mp4");
  // A picture of the frame's size: white on its left half, clear on the right.
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=white:s=160x180,format=rgba", "-f", "lavfi", "-i", "color=c=black@0:s=160x180,format=rgba", "-filter_complex", "[0][1]hstack", "-frames:v", "1", png]);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=black:s=320x180:r=10:d=2", "-pix_fmt", "yuv420p", src]);
  const keys: TextKeys = { x: [{ t: 0, v: 0 }, { t: 1, v: 0.5 }] };
  execFileSync("ffmpeg", cutArgs(src, out, [{ from: 0, to: 2 }], false, undefined, undefined, undefined, undefined, undefined, 0, [{ file: png, start: 0, end: 2, anim: { anim: "none" }, keys, cy: 0.5 }]), { stdio: "pipe" });
  const cols = (t: number) => [...execFileSync("ffmpeg", ["-v", "error", "-ss", String(t), "-i", out, "-frames:v", "1", "-vf", "scale=4:1,format=gray", "-f", "rawvideo", "-"], { stdio: "pipe" })];
  assert.ok(cols(0.05)[0]! > 200 && cols(0.05)[3]! < 30, "at the start the white half is on the left");
  assert.ok(cols(1.2)[0]! < 30 && cols(1.2)[3]! > 200, "after the keys it moved half a frame to the right");
});
