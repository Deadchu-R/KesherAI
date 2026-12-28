import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanTextAnim, textAnimFilter, textAnimSeconds, TEXT_ANIM_TRAVEL, cleanPieces, isTyped, isWavy, pieceTimes, pieceDy, pieceDyExpr, MAX_PIECES, LETTER_FADE, WAVE_AMP, WAVE_FREQ, WAVE_PHASE_STEP, BOUNCE_DROP, BOUNCE_FREQ, BOUNCE_DECAY, type Piece } from "./video-textanim.js";
import { execFileSync } from "node:child_process";
import { mkdtempSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cutArgs } from "./video-cut.js";
// @ts-expect-error plain browser script, it sets globalThis.KTextAnim
import "../../../plugins/video-editor/ui/textanim.js";

type Look = { opacity: number; dy: number };
const G = globalThis as unknown as { KTextAnim: { clean(x: unknown): Record<string, string>; seconds(t: unknown): number; at(t: unknown, now: number): Look } };

test("only a known kind and speed stay; the defaults are dropped", () => {
  assert.deepEqual(cleanTextAnim({ anim: "rise", animSpeed: "slow" }), { anim: "rise", animSpeed: "slow" });
  assert.deepEqual(cleanTextAnim({ anim: "fade", animSpeed: "normal" }), {});
  assert.deepEqual(cleanTextAnim({ anim: "spin;drawtext", animSpeed: 3 }), {});
  assert.deepEqual(cleanTextAnim(null), {});
});

test("the page's cleaner and timing match the export's", () => {
  for (const x of [{ anim: "drop" }, { anim: "none", animSpeed: "fast" }, { anim: "x" }, {}, null, { animSpeed: "slow" }]) assert.deepEqual(G.KTextAnim.clean(x), cleanTextAnim(x));
  for (const dur of [0.3, 1, 3]) for (const x of [{}, { animSpeed: "fast" }, { animSpeed: "slow" }, { anim: "none" }]) {
    assert.ok(Math.abs(G.KTextAnim.seconds({ ...x, start: 2, end: 2 + dur }) - textAnimSeconds(cleanTextAnim(x), dur)) < 1e-9);
  }
});

test("a short text gets at most a third of its time for each of in and out; none has no time", () => {
  assert.equal(textAnimSeconds({}, 3), 0.25);
  assert.equal(textAnimSeconds({ animSpeed: "slow" }, 3), 0.5);
  assert.ok(Math.abs(textAnimSeconds({ animSpeed: "slow" }, 0.6) - 0.2) < 1e-9);
  assert.equal(textAnimSeconds({ anim: "none" }, 3), 0);
  assert.equal(textAnimSeconds({}, NaN), 0);
});

test("the page's look: fade ramps, rise starts below and leaves upward, drop the other way round", () => {
  const t = { start: 1, end: 3 };
  assert.deepEqual(G.KTextAnim.at(t, 2), { opacity: 1, dy: 0 });
  assert.equal(G.KTextAnim.at(t, 1).opacity, 0);
  assert.ok(Math.abs(G.KTextAnim.at(t, 1.125).opacity - 0.5) < 1e-9);
  assert.equal(G.KTextAnim.at(t, 1.125).dy, 0);
  const rise = { ...t, anim: "rise" };
  assert.ok(Math.abs(G.KTextAnim.at(rise, 1).dy - TEXT_ANIM_TRAVEL) < 1e-9);
  assert.ok(G.KTextAnim.at(rise, 2.95).dy < 0);
  assert.ok(G.KTextAnim.at({ ...t, anim: "drop" }, 1).dy < 0);
  assert.deepEqual(G.KTextAnim.at({ ...t, anim: "none" }, 1), { opacity: 1, dy: 0 });
  assert.deepEqual(G.KTextAnim.at({ ...t, anim: "none" }, 3), { opacity: 0, dy: 0 });
});

test("the export's filter: the old fade is unchanged, none has no fades, a slide moves the overlay", () => {
  assert.deepEqual(textAnimFilter({}, 0.5, 2), { fades: ",fade=t=in:st=0.500:d=0.250:alpha=1,fade=t=out:st=1.750:d=0.250:alpha=1", y: "0" });
  assert.deepEqual(textAnimFilter({ anim: "none" }, 0.5, 2), { fades: "", y: "0" });
  const r = textAnimFilter({ anim: "rise" }, 1, 3);
  assert.match(r.y, /^if\(lt\(t,1\.000\+0\.250\),H\*0\.050\*\(1-\(t-1\.000\)\/0\.250\),if\(gt\(t,2\.750\),-H\*0\.050\*\(t-2\.750\)\/0\.250,0\)\)$/);
  assert.match(textAnimFilter({ anim: "drop", animSpeed: "fast" }, 1, 3).y, /H\*-0\.050/);
});

test("cutArgs puts the choice into the graph; a text without one keeps the old graph", () => {
  const g = (anim?: object) => { const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 4 }], true, undefined, undefined, undefined, undefined, undefined, 0, [{ file: "t.png", start: 1, end: 3, ...(anim ? { anim } : {}) }]); return a[a.indexOf("-filter_complex") + 1]!; };
  assert.match(g(), /overlay=0:0:enable=/);
  assert.match(g({ anim: "none" }), /\[1:v\]format=rgba\[x0\];\[vj\]\[x0\]overlay=0:0:enable=/);
  assert.match(g({ anim: "rise" }), /overlay=0:'if\(lt\(t,/);
});

// ---- typewriter / letter by letter ----
type TA = { isTyped(t: unknown): boolean; pieceTimes(n: number, t: unknown): number[]; pieceAlpha(t: unknown, times: number[], i: number, now: number): number; pieceDy(t: unknown, times: number[], i: number, now: number): number; piecesOf(lines: unknown[], measure: (s: string) => number, w: number, h: number): number[][] };
const K = (globalThis as unknown as { KTextAnim: TA }).KTextAnim;

test("typed kinds are known and kept; the page and the export time the pieces the same", () => {
  assert.deepEqual(cleanTextAnim({ anim: "type" }), { anim: "type" });
  assert.deepEqual(cleanTextAnim({ anim: "letters", animSpeed: "fast" }), { anim: "letters", animSpeed: "fast" });
  assert.ok(isTyped({ anim: "type" }) && !isTyped({ anim: "rise" }) && K.isTyped({ anim: "letters" }) && !K.isTyped({}));
  for (const sp of [undefined, "fast", "slow"]) for (const n of [1, 5, 40]) for (const dur of [0.5, 3, 10]) {
    const t = { anim: "type", ...(sp ? { animSpeed: sp } : {}), start: 2, end: 2 + dur };
    const a = pieceTimes(n, cleanTextAnim(t), t.start, t.end), b = K.pieceTimes(n, t);
    assert.equal(a.length, b.length);
    a.forEach((x, i) => assert.ok(Math.abs(x - b[i]!) < 1e-9));
  }
});

test("typing takes at most 70% of the text's time; the last piece starts before the end", () => {
  const times = pieceTimes(100, { anim: "type" }, 0, 2);
  assert.ok(times[99]! < 1.4 + 1e-9);
  assert.equal(times[0], 0);
  assert.ok(Math.abs(pieceTimes(8, { anim: "type" }, 1, 20)[7]! - (1 + (7 * 0.5) / 8)) < 1e-9);
});

test("a typed piece is there or not; a letters piece fades in over LETTER_FADE; the typed text has no fade-in", () => {
  const t = { anim: "type", start: 0, end: 4 }, times = [1, 2];
  assert.equal(K.pieceAlpha(t, times, 0, 0.99), 0);
  assert.equal(K.pieceAlpha(t, times, 0, 1), 1);
  assert.ok(Math.abs(K.pieceAlpha({ ...t, anim: "letters" }, times, 0, 1 + LETTER_FADE / 2) - 0.5) < 1e-9);
  assert.equal(G.KTextAnim.at(t, 0).opacity, 1);
  assert.equal(G.KTextAnim.at(t, 0.01).opacity, 1);
});

test("the pieces: one per letter in reading order (left to right, or right to left for Hebrew), edges reach the frame", () => {
  const m = (s: string) => s.length * 10;
  const ltr = K.piecesOf([{ text: "abc", x0: 100, x1: 130, y0: 40, y1: 60, rtl: false }], m, 400, 100);
  assert.deepEqual(ltr, [[0, 0, 110, 100], [110, 0, 10, 100], [120, 0, 280, 100]]);
  const rtl = K.piecesOf([{ text: "שלום", x0: 100, x1: 140, y0: 40, y1: 60, rtl: true }], m, 400, 100);
  assert.equal(rtl.length, 4);
  assert.deepEqual(rtl[0], [130, 0, 270, 100]);
  assert.equal(rtl[3]![0], 0);
  const two = K.piecesOf([{ text: "a", x0: 0, x1: 10, y0: 10, y1: 30, rtl: false }, { text: "b", x0: 0, x1: 10, y0: 40, y1: 60, rtl: false }], m, 100, 100);
  assert.equal(two[0]![1], 0);
  assert.equal(two[0]![1]! + two[0]![3]!, 35);
  assert.equal(two[1]![1], 35);
  assert.equal(two[1]![1]! + two[1]![3]!, 100);
});

test("a long text is grouped to at most MAX_PIECES pieces that still cover every letter", () => {
  const text = "x".repeat(200);
  const ps = K.piecesOf([{ text, x0: 0, x1: 2000, y0: 0, y1: 20, rtl: false }], (s) => s.length * 10, 2000, 100);
  assert.ok(ps.length <= MAX_PIECES);
  assert.equal(ps.reduce((n, p) => n + p[2]!, 0), 2000);
});

test("cleanPieces keeps only whole rectangles inside the frame, at most MAX_PIECES", () => {
  assert.deepEqual(cleanPieces([[1.4, 2, 30, 40], [1, 2, 0, 5], "x", [-1, 0, 5, 5], [1, 2, 3]]), [[1, 2, 30, 40]]);
  assert.equal(cleanPieces(Array.from({ length: 200 }, () => [0, 0, 5, 5])).length, MAX_PIECES);
  assert.deepEqual(cleanPieces(null), []);
});

test("cutArgs: a typed text is cropped into pieces, each shown from its second; one without pieces keeps the fade", () => {
  const g = (t: object) => { const a = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 4 }], true, undefined, undefined, undefined, undefined, undefined, 0, [{ file: "t.png", start: 1, end: 3, ...t }]); return a[a.indexOf("-filter_complex") + 1]!; };
  const typed = g({ anim: { anim: "letters" }, pieces: [[0, 0, 100, 50], [100, 0, 100, 50]] });
  assert.match(typed, /\[1:v\]format=rgba,split=2\[x0s0\]\[x0s1\]/);
  assert.match(typed, /crop=100:50:100:0,format=rgba,fade=t=in:st=\d\.\d+:d=0\.180:alpha=1,fade=t=out/);
  assert.match(typed, /\[x0o0\]\[x0p1\]overlay=x='[^']+':y='[^']+':eval=frame:enable='between\(t,/);
  assert.match(typed, /\[v\]/);
  assert.match(g({ anim: { anim: "type" } }), /fade=t=in/); // no pieces: plain path
});

test("real FFmpeg runs of per-letter text with and without keys finish", { skip: !hasFfmpeg() }, () => {
  const dir = mkdtempSync(join(tmpdir(), "kesher-ta-"));
  const png = join(dir, "t.png"), src = join(dir, "s.mp4"), out = join(dir, "o.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=white@0.8:s=320x180:d=1,format=rgba", "-frames:v", "1", png]);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "color=c=blue:s=320x180:r=10:d=2", "-pix_fmt", "yuv420p", src]);
  const keys = { s: [{ t: 0, v: 1 }, { t: 1, v: 1.5 }], x: [{ t: 0, v: 0 }, { t: 1, v: 0.1 }], o: [{ t: 0, v: 1 }, { t: 1, v: 0.5 }] };
  const text = { file: png, start: 0.2, end: 1.8, anim: { anim: "letters" as const }, pieces: [[0, 0, 100, 180], [100, 0, 100, 180], [200, 0, 120, 180]] as Piece[], cy: 0.5, keys };
  execFileSync("ffmpeg", cutArgs(src, out, [{ from: 0, to: 2 }], false, undefined, undefined, undefined, undefined, undefined, 0, [text]), { stdio: "pipe" });
  assert.ok(statSync(out).size > 1000);
  // a typewriter without keys, and a plain text with only keys
  const out2 = join(dir, "o2.mp4"), out3 = join(dir, "o3.mp4");
  execFileSync("ffmpeg", cutArgs(src, out2, [{ from: 0, to: 2 }], false, undefined, undefined, undefined, undefined, undefined, 0, [{ ...text, anim: { anim: "type" }, keys: undefined }]), { stdio: "pipe" });
  execFileSync("ffmpeg", cutArgs(src, out3, [{ from: 0, to: 2 }], false, undefined, undefined, undefined, undefined, undefined, 0, [{ file: png, start: 0.2, end: 1.8, keys }]), { stdio: "pipe" });
  assert.ok(statSync(out2).size > 1000 && statSync(out3).size > 1000);
  for (const anim of ["wave", "bounce"] as const) {
    const motionOut = join(dir, `${anim}.mp4`);
    execFileSync("ffmpeg", cutArgs(src, motionOut, [{ from: 0, to: 2 }], false, undefined, undefined, undefined, undefined, undefined, 0, [{ ...text, anim: { anim } }]), { stdio: "pipe" });
    assert.ok(statSync(motionOut).size > 1000);
  }
});

function hasFfmpeg(): boolean { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } }

// ---- wave and bounce per letter ----
test("wave and bounce are known kinds; the page and the export move each piece the same", () => {
  assert.deepEqual(cleanTextAnim({ anim: "wave" }), { anim: "wave" });
  assert.deepEqual(cleanTextAnim({ anim: "bounce", animSpeed: "fast" }), { anim: "bounce", animSpeed: "fast" });
  assert.ok(isWavy({ anim: "wave" }) && isWavy({ anim: "bounce" }) && !isWavy({ anim: "type" }) && !isWavy({}));
  const t = { start: 1, end: 5 };
  for (const anim of ["wave", "bounce"] as const) {
    const a = cleanTextAnim({ anim, ...t });
    const clip = { ...t, anim };
    const times = pieceTimes(4, a, t.start, t.end);
    assert.ok(K.isTyped(clip));
    assert.deepEqual(K.pieceTimes(4, clip), times);
    assert.equal(G.KTextAnim.at(clip, t.start).opacity, 1);
    assert.equal(K.pieceAlpha(clip, times, 1, t.start), 0);
    assert.equal(K.pieceAlpha(clip, times, 1, times[1]!), 1);
    for (const i of [0, 1, 3]) for (const now of [0.5, 1, 1.1, 1.5, 2.3, 4.9]) {
      assert.ok(Math.abs(K.pieceDy(clip, times, i, now) - pieceDy(a, times, i, now)) < 1e-9, `${anim} piece ${i} at ${now}`);
    }
  }
  // before its second a piece sits still; the other kinds never move
  assert.equal(pieceDy({ anim: "wave" }, [1], 0, 0.9), 0);
  assert.equal(pieceDy({ anim: "type" }, [1], 0, 2), 0);
  assert.equal(K.pieceDy({ anim: "letters" }, [1], 0, 2), 0);
});

test("wave: each piece moves up and down with its own phase; bounce drops in from above and settles", () => {
  const times = [0, 0, 0];
  // wave: piece 0 at its start is at rest, a quarter period later it is at its highest; later pieces are shifted
  assert.equal(Math.abs(pieceDy({ anim: "wave" }, times, 0, 0)), 0);
  assert.ok(Math.abs(pieceDy({ anim: "wave" }, times, 0, 1 / (4 * WAVE_FREQ)) + WAVE_AMP) < 1e-9);
  assert.ok(Math.abs(pieceDy({ anim: "wave" }, times, 0, 1 / (2 * WAVE_FREQ))) < 1e-9);
  assert.ok(Math.abs(pieceDy({ anim: "wave" }, times, 1, 0) - (-WAVE_AMP * Math.sin(WAVE_PHASE_STEP))) < 1e-9);
  assert.ok(Math.abs(pieceDy({ anim: "wave" }, times, 2, 0) - (-WAVE_AMP * Math.sin(2 * WAVE_PHASE_STEP))) < 1e-9);
  // bounce: at its start it is a full drop above its place, then it comes down and settles to 0
  assert.ok(Math.abs(pieceDy({ anim: "bounce" }, times, 0, 0) + BOUNCE_DROP) < 1e-9);
  assert.ok(Math.abs(pieceDy({ anim: "bounce" }, times, 0, 1 / (2 * BOUNCE_FREQ)) - BOUNCE_DROP * Math.exp(-BOUNCE_DECAY / (2 * BOUNCE_FREQ))) < 1e-9);
  assert.ok(Math.abs(pieceDy({ anim: "bounce" }, times, 0, 5)) < 1e-9);
  // the expression the export writes is the same formula, with the piece's phase and start second
  assert.equal(pieceDyExpr({ anim: "wave" }, 2, 1.5), `-0.020*sin(2*PI*2*max(0,t-1.500)+${(2 * WAVE_PHASE_STEP).toFixed(3)})`);
  assert.equal(pieceDyExpr({ anim: "bounce" }, 0, 1.5), `-0.040*exp(-6*(t-1.500))*cos(2*PI*3*(t-1.500))`);
  assert.equal(pieceDyExpr({ anim: "type" }, 0, 1.5), "0");
});

test("cutArgs exports wave and bounce as staggered motion on each letter", () => {
  const g = (anim: "wave" | "bounce" | "type" | "letters") => {
    const pieces: Piece[] = [[0, 0, 100, 50], [100, 0, 100, 50]];
    const args = cutArgs("in.mp4", "out.mp4", [{ from: 0, to: 4 }], true, undefined, undefined, undefined, undefined, undefined, 0, [{ file: "t.png", start: 1, end: 3, anim: { anim }, pieces }]);
    return args[args.indexOf("-filter_complex") + 1]!;
  };
  const wave = g("wave");
  assert.match(wave, /overlay=x='[^']+':y='[^']*main_h\*\(-0\.020\*sin\(2\*PI\*2\*max\(0,t-1\.000\)\+0\.000\)\)'/);
  assert.match(wave, /overlay=x='[^']+':y='[^']*main_h\*\(-0\.020\*sin\(2\*PI\*2\*max\(0,t-1\.063\)\+0\.600\)\)'/);
  assert.doesNotMatch(wave, /fade=t=in/); // no whole-text fade-in for the wavy kinds
  const bounce = g("bounce");
  assert.match(bounce, /main_h\*\(-0\.040\*exp\(-6\*\(t-1\.000\)\)\*cos\(2\*PI\*3\*\(t-1\.000\)\)\)/);
  assert.match(bounce, /main_h\*\(-0\.040\*exp\(-6\*\(t-1\.063\)\)\*cos\(2\*PI\*3\*\(t-1\.063\)\)\)/);
  assert.match(bounce, /enable='between\(t,1\.063,3\.000\)'/);
  assert.doesNotMatch(bounce, /fade=t=in/);
  assert.doesNotMatch(g("type"), /\+main_h\*\(/);
  assert.doesNotMatch(g("letters"), /\+main_h\*\(/);
});
