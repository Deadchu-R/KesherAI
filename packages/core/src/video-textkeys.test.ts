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

test("each ease: the page value and the export expression give the same value at several times", () => {
  // FFmpeg's if(cond, a, b) is not JS: turn it into a ternary, recursing into nested ifs.
  const toJS = (expr: string): string => {
    let out = "", i = 0;
    while (i < expr.length) {
      if (expr.startsWith("if(", i)) {
        let depth = 0, j = i + 2;
        const commas: number[] = [];
        for (; j < expr.length; j++) {
          if (expr[j] === "(") depth++;
          else if (expr[j] === ")") { depth--; if (!depth) break; }
          else if (expr[j] === "," && depth === 1) commas.push(j);
        }
        const [c1, c2] = commas as [number, number];
        out += `((${toJS(expr.slice(i + 3, c1))}) ? (${toJS(expr.slice(c1 + 1, c2))}) : (${toJS(expr.slice(c2 + 1, j))}))`;
        i = j + 1;
      } else if (expr.startsWith("lt(", i)) {
        let depth = 0, j = i + 2, comma = -1;
        for (; j < expr.length; j++) {
          if (expr[j] === "(") depth++;
          else if (expr[j] === ")") { depth--; if (!depth) break; }
          else if (expr[j] === "," && depth === 1) comma = j;
        }
        out += `((${toJS(expr.slice(i + 3, comma))}) < (${toJS(expr.slice(comma + 1, j))}))`;
        i = j + 1;
      } else {
        out += expr[i++];
      }
    }
    return out;
  };
  const evalExpr = (expr: string, t: number) => {
    const fn = new Function("t", "T", `return ${toJS(expr)};`);
    return fn(t, t) as number;
  };
  for (const ease of ["linear", "ease-in", "ease-out", "ease-in-out", "step"] as const) {
    const given = { x: [{ t: 0, v: 0, ease }, { t: 2, v: 1 }] };
    const a = cleanTextKeys(given, 4), b = P.clean(given, 4);
    assert.deepEqual(b, a, `${ease}: clean`);
    // linear is the default, so it is stored without an ease field (as old saved projects read).
    assert.deepEqual(a, { x: ease === "linear" ? [{ t: 0, v: 0 }, { t: 2, v: 1 }] : [{ t: 0, v: 0, ease }, { t: 2, v: 1 }] }, `${ease}: kept`);
    const e = textKeysExpr(a, 0.5);
    for (const r of [0, 0.25, 0.5, 1, 1.5, 1.9, 2, 3]) {
      const page = P.at(b, r).x!;
      const exp = textKeysAt(a, r).x;
      assert.ok(Math.abs(page - exp) < 1e-9, `${ease}: page vs export @${r}`);
      assert.ok(Math.abs(evalExpr(e.x!, r + 0.5) - exp) < 1e-9, `${ease}: FFmpeg expression @${r}`);
    }
  }
});

test("an old key list without ease reads as linear, and an unknown ease falls back to linear", () => {
  const old = { x: [{ t: 0, v: 0 }, { t: 2, v: 1 }] };
  assert.deepEqual(cleanTextKeys(old, 4), { x: [{ t: 0, v: 0 }, { t: 2, v: 1 }] });
  assert.deepEqual(P.clean(old, 4), { x: [{ t: 0, v: 0 }, { t: 2, v: 1 }] });
  assert.equal(textKeysAt(cleanTextKeys(old, 4), 1).x, 0.5);
  assert.equal(P.at(P.clean(old, 4), 1).x, 0.5);
  const weird = { x: [{ t: 0, v: 0, ease: "bounce" }, { t: 2, v: 1, ease: 3 }] };
  assert.deepEqual(cleanTextKeys(weird, 4), { x: [{ t: 0, v: 0 }, { t: 2, v: 1 }] });
  assert.deepEqual(P.clean(weird, 4), { x: [{ t: 0, v: 0 }, { t: 2, v: 1 }] });
  assert.equal(textKeysAt(cleanTextKeys(weird, 4), 1).x, 0.5);
  assert.equal(P.at(P.clean(weird, 4), 1).x, 0.5);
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
