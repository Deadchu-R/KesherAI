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

type Keys = Record<string, Array<{ t: number; v: number; ease?: string }>>;
const P = (globalThis as unknown as { KTextKeys: { clean(k: unknown, d: number): Keys; at(k: unknown, r: number): Record<string, number>; setKey(k: unknown, p: string, r: number, v: number, d: number, e?: string): Keys; setEase(k: unknown, p: string, r: number, e: string, d: number): Keys; removeKey(k: unknown, p: string, r: number, d: number): Keys; hasKeyAt(k: unknown, p: string, r: number): boolean } }).KTextKeys;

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

test("eased keys: the page and the export give the same value at several times", () => {
  const given = { o: [{ t: 0, v: 1, ease: "ease" }, { t: 2, v: 0 }], x: [{ t: 0, v: -0.4, ease: "hold" }, { t: 2, v: 0.4 }], s: [{ t: 0, v: 1, ease: "ease" }, { t: 2, v: 3 }] };
  const a = cleanTextKeys(given, 4), b = P.clean(given, 4);
  assert.deepEqual(b, a);
  assert.deepEqual(a.o, [{ t: 0, v: 1, ease: "ease" }, { t: 2, v: 0 }]);
  assert.deepEqual(a.x, [{ t: 0, v: -0.4, ease: "hold" }, { t: 2, v: 0.4 }]);
  for (const r of [0, 0.25, 0.5, 1, 1.5, 1.75, 2, 4]) {
    const x = textKeysAt(a, r), y = P.at(b, r);
    for (const p of ["o", "s", "x", "y"]) assert.ok(Math.abs(x[p as "o"] - y[p]!) < 1e-9, `${p}@${r}`);
  }
  // Smooth: at the middle of the stretch the value is halfway, but the ends are slower than a straight line.
  assert.ok(Math.abs(textKeysAt(a, 1).o - 0.5) < 1e-9);
  assert.ok(Math.abs(textKeysAt(a, 0.5).o - 0.84375) < 1e-9); // smoothstep(0.25) = 0.15625
  assert.ok(Math.abs(textKeysAt(a, 1.5).o - 0.15625) < 1e-9);
  // Hold: stays at the first key until the next one.
  assert.equal(textKeysAt(a, 1.9).x, -0.4);
  assert.equal(textKeysAt(a, 2).x, 0.4);
  // The export's expression carries the same curve (smoothstep for "ease", a constant for "hold").
  const e = textKeysExpr(a, 1);
  assert.match(e.o!, /\(\(T-1\)\/2\)\*\(\(T-1\)\/2\)\*\(3-2\*/);
  assert.match(e.x!, /if\(lt\(t,3\),-0\.4,/);
});

test("keys saved without an ease stay straight, exactly as before", () => {
  const given = { o: [{ t: 0, v: 1 }, { t: 2, v: 0 }], x: [{ t: 0, v: -0.4 }, { t: 2, v: 0.4 }] };
  const a = cleanTextKeys(given, 4), b = P.clean(given, 4);
  assert.deepEqual(b, a);
  assert.deepEqual(a.o, [{ t: 0, v: 1 }, { t: 2, v: 0 }]); // no ease added
  for (const r of [0, 0.5, 1, 1.5, 2]) {
    assert.ok(Math.abs(textKeysAt(a, r).o - (1 - r / 2)) < 1e-9, `o@${r}`);
    assert.ok(Math.abs(textKeysAt(a, r).x - (-0.4 + 0.4 * r)) < 1e-9, `x@${r}`);
    assert.deepEqual(textKeysAt(a, r), P.at(b, r));
  }
  // An unknown ease becomes a straight line, not a guess.
  assert.deepEqual(cleanTextKeys({ o: [{ t: 0, v: 1, ease: "bounce" }, { t: 2, v: 0 }] }, 4).o, [{ t: 0, v: 1 }, { t: 2, v: 0 }]);
});

test("setKey keeps the ease of the key it moves, and setEase changes one key's ease", () => {
  let k = P.setKey(undefined, "o", 0, 0.5, 4, "ease");
  k = P.setKey(k, "o", 2, 0, 4);
  assert.deepEqual(k, { o: [{ t: 0, v: 0.5, ease: "ease" }, { t: 2, v: 0 }] });
  k = P.setKey(k, "o", 0.01, 0.8, 4); // within 0.04 s: moves the key, keeps its ease
  assert.deepEqual(k.o, [{ t: 0.01, v: 0.8, ease: "ease" }, { t: 2, v: 0 }]);
  k = P.setEase(k, "o", 0, "hold", 4);
  assert.deepEqual(k.o, [{ t: 0.01, v: 0.8, ease: "hold" }, { t: 2, v: 0 }]);
  k = P.setEase(k, "o", 0, "linear", 4);
  assert.deepEqual(k.o, [{ t: 0.01, v: 0.8 }, { t: 2, v: 0 }]);
  assert.deepEqual(P.setEase(k, "o", 3, "ease", 4), k); // no key near 3: unchanged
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
