import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CAPTION_COLORS, CAPTION_HIGHLIGHT, CAPTION_PLACES, CAPTION_SIZES, captionForceStyle, cleanCaptionStyle } from "./video-capstyle.js";
import { LETTER_FADE, MAX_PIECES, TEXT_ANIM_SECONDS, TEXT_ANIM_TRAVEL, TYPE_CPS, TYPE_SHARE, cleanPieces, cleanTextAnim, pieceGraph, pieceTimes, textAnimFilter, textAnimSeconds } from "./video-textanim.js";

/**
 * Golden cases for the Rust port (apps/kesherd/crates/kesher-core/src/video_text.rs): one JSON line per case. The file
 * is compared here; `KESHER_WRITE_GOLDEN=1` writes it again.
 */
const FIXTURE = fileURLToPath(new URL("../../../apps/kesherd/crates/kesher-core/tests/fixtures/video_text.jsonl", import.meta.url));

const lines: string[] = [];
const add = (fn: string, input: unknown, out: unknown) => lines.push(JSON.stringify({ fn, in: input, out: out === undefined ? null : out }));

add("consts", null, { sizes: CAPTION_SIZES, colors: CAPTION_COLORS, highlight: CAPTION_HIGHLIGHT, places: CAPTION_PLACES, seconds: TEXT_ANIM_SECONDS, cps: TYPE_CPS, share: TYPE_SHARE, fade: LETTER_FADE, max: MAX_PIECES, travel: TEXT_ANIM_TRAVEL });

const looks: unknown[] = [
  null, undefined, 5, "x", [], {}, { size: "m" }, { size: "s" }, { size: "l", color: "yellow" }, { size: "xl" }, { size: "toString" }, { size: 3 },
  { color: "white" }, { color: "cyan", pos: "top" }, { color: "green", pos: "middle", box: true }, { color: "constructor" }, { pos: "bottom" }, { pos: "middle" },
  { box: true }, { box: "yes" }, { box: false }, { karaoke: true }, { karaoke: 1 }, { karaoke: true, color: "yellow" }, { karaoke: true, color: "green", box: true, size: "l", pos: "top" },
  { size: "m", color: "white", pos: "bottom", box: false, karaoke: false, extra: 1 },
];
for (const l of looks) {
  add("caption-clean", l ?? null, cleanCaptionStyle(l));
  for (const words of [false, true]) add("caption-style", { style: l ?? null, words }, captionForceStyle(l as never, words));
}

const anims: unknown[] = [
  null, 7, [], {}, { anim: "fade" }, { anim: "none" }, { anim: "rise" }, { anim: "drop" }, { anim: "type" }, { anim: "letters" }, { anim: "spin" }, { anim: "toString" }, { anim: 1 },
  { animSpeed: "normal" }, { animSpeed: "fast" }, { animSpeed: "slow" }, { animSpeed: "turbo" },{ anim: "rise", animSpeed: "slow" }, { anim: "type", animSpeed: "fast" },
  { anim: "letters", animSpeed: "slow" }, { anim: "drop", animSpeed: "fast" }, { anim: "none", animSpeed: "slow" },
];
for (const a of anims) add("anim-clean", a, cleanTextAnim(a));

const cleaned = anims.map((a) => cleanTextAnim(a));
const spans: Array<[number, number]> = [[0, 0], [0, 0.3], [0, 1], [1, 3], [2.5, 2.5], [4, 1], [0, 10], [1.0625, 5.0625], [0.0005, 2], [3, 3.0005], [12.3456, 20.1]];
for (const a of cleaned) {
  for (const [s, e] of spans) {
    add("anim-seconds", { a, duration: e - s }, textAnimSeconds(a, e - s));
    add("anim-filter", { a, start: s, end: e }, textAnimFilter(a, s, e));
  }
  for (const n of [0, 1, 2, 5, 12, 48]) for (const [s, e] of spans) add("piece-times", { n, a, start: s, end: e }, pieceTimes(n, a, s, e));
}

const pieceInputs: unknown[] = [
  null, "x", {}, [], [[0, 0, 10, 10]], [[0, 0, 10]], [[0, 0, 10, 10, 1]], [["0", 0, 10, 10]], [[0, 0, 10, null]], [[1.4, 2.5, 3.5, 4.49]], [[-0.4, 0, 1, 1]], [[-1, 0, 1, 1]],
  [[0, 0, 0.4, 1]], [[0, 0, 0.5, 1]], [[16383, 0, 1, 1]], [[16383, 0, 2, 1]], [[0, 16380, 4, 4]], [[0, 16380, 5, 4]], [[0, 0, 16384, 16384]], [[0, 0, 16385, 1]], [[1e300, 0, 1, 1]],
  [[0, 0, 5, 5], "bad", [1, 2, 3, 4], [9, 9, 0, 9]],
  Array.from({ length: 60 }, (_, i) => [i * 10, 0, 8, 12]),
];
for (const p of pieceInputs) add("pieces-clean", p, cleanPieces(p));

const rows = (n: number) => Array.from({ length: n }, (_, i) => [(i % 6) * 40, Math.floor(i / 6) * 60, 36, 50] as [number, number, number, number]);
const keysList = [{}, { o: "clip(t/2,0,1)" }, { s: "1+0.1*t" }, { x: "0.1*t", y: "-0.05*t" }, { o: "1-t/9", s: "1.5", x: "0.2", y: "0.1" }, { o: "", s: "", x: "", y: "" }];
for (const a of cleaned) {
  for (const pieces of [rows(0), rows(1), rows(3), rows(13)]) {
    for (const keysExpr of keysList) {
      const [s, e] = [1.5, 6.25];
      const slideY = textAnimFilter(a, s, e).y;
      for (const cy of [0.5, 0.123456, -1, 2]) {
        const input = { from: "v0", to: "vout", src: "3:v", id: "t1", pieces, anim: a, start: s, end: e, keysExpr, cy, slideY };
        add("piece-graph", input, pieceGraph(input));
      }
    }
  }
}
const lone = { from: "base", to: "out", src: "2:v", id: "z", pieces: rows(4), anim: cleanTextAnim({ anim: "letters" }), start: 0, end: 0.4, keysExpr: {}, cy: 0.9, slideY: "0" };
add("piece-graph", lone, pieceGraph(lone));

test("the golden file of the Rust video_text port is up to date", () => {
  assert.ok(lines.length > 300);
  const text = lines.join("\n") + "\n";
  if (process.env.KESHER_WRITE_GOLDEN === "1" || !existsSync(FIXTURE)) writeFileSync(FIXTURE, text);
  assert.equal(readFileSync(FIXTURE, "utf8"), text);
});
