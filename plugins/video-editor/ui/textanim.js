// The video editor's title animation as pure functions (no page, no clock): how a text comes in and goes out. Like
// CapCut's text "In / Out" animations and Premiere's Essential Graphics: fade (the default), none, rise (slides up in,
// away upward) and drop (slides down in, away downward), each fast, normal or slow. packages/core/src/video-textanim.ts
// holds the export's copy (a test keeps the two the same): FFmpeg fades the alpha and moves the overlay by the same maths.
(function () {
  "use strict";

  /** The animations one may choose; "fade" is also what an older text (with no `anim`) does. */
  const KINDS = ["fade", "none", "rise", "drop", "type", "letters", "wave", "bounce"];
  /** Seconds one way (in, and again out) for each speed; a short text gets at most a third of its time. */
  const SPEEDS = { fast: 0.12, normal: 0.25, slow: 0.5 };
  /** Letters per second for the typed kinds ("type" = typewriter, "letters" = each fades in), by speed. */
  const TYPE_CPS = { fast: 28, normal: 16, slow: 8 };
  /** The most of the text's time the typing may take. */
  const TYPE_SHARE = 0.7;
  /** Seconds one letter takes to fade in for "letters". */
  const LETTER_FADE = 0.18;
  /** The most pieces (letter groups) one typed text is cut into. */
  const MAX_PIECES = 48;
  /** How far a sliding text travels, as a share of the frame's height. */
  const TRAVEL = 0.05;
  /** Wave: how far a piece moves up and down, as a share of the frame's height, and how fast it moves. */
  const WAVE_AMP = 0.02, WAVE_FREQ = 2, WAVE_PHASE_STEP = 0.6;
  /** Bounce: how far above its place a piece drops in from, and how fast the bounce settles. */
  const BOUNCE_DROP = 0.04, BOUNCE_FREQ = 3, BOUNCE_DECAY = 6;

  /** Only a known kind and speed from anything saved; the defaults (fade, normal) stay missing so an old text is unchanged. */
  function clean(given) {
    const g = given && typeof given === "object" ? given : {};
    const out = {};
    if (typeof g.anim === "string" && KINDS.includes(g.anim) && g.anim !== "fade") out.anim = g.anim;
    if (typeof g.animSpeed === "string" && g.animSpeed in SPEEDS && g.animSpeed !== "normal") out.animSpeed = g.animSpeed;
    return out;
  }

  /** The seconds each of the in and out takes for this text (0 for "none"). */
  function seconds(t) {
    const c = clean(t);
    if (c.anim === "none") return 0;
    const dur = Number(t?.end) - Number(t?.start);
    return Math.max(0, Math.min(SPEEDS[c.animSpeed ?? "normal"], (Number.isFinite(dur) ? dur : 0) / 3));
  }

  /**
   * How the text looks at timeline second `now`: `opacity` (0..1) and `dy`, how far down from its place, as a share of
   * the frame's height (rise starts below and leaves upward, drop the other way round).
   */
  function at(t, now) {
    const d = seconds(t);
    if (!(d > 0)) return { opacity: now >= t.start && now < t.end ? 1 : 0, dy: 0 };
    const p = Math.min(1, Math.max(0, (now - t.start) / d)); // 0 → 1 while coming in
    const q = Math.min(1, Math.max(0, (t.end - now) / d)); // 1 → 0 while going out
    const dir = clean(t).anim === "rise" ? 1 : clean(t).anim === "drop" ? -1 : 0;
    const dy = p < 1 ? dir * TRAVEL * (1 - p) : q < 1 ? -dir * TRAVEL * (1 - q) : 0;
    // Piece animations show each letter at its own time and fade the whole text out.
    return { opacity: Math.min(isTyped(t) ? (now >= t.start ? 1 : 0) : p, q), dy };
  }

  /** Whether the text is drawn and exported in separate letter pieces. */
  const isTyped = (t) => { const a = clean(t).anim; return a === "type" || a === "letters" || a === "wave" || a === "bounce"; };

  /** The second each of `n` pieces starts to show (the same sums as pieceTimes in video-textanim.ts). */
  function pieceTimes(n, t) {
    const c = clean(t);
    const span = Math.min(n / TYPE_CPS[c.animSpeed ?? "normal"], TYPE_SHARE * Math.max(0, t.end - t.start));
    return Array.from({ length: n }, (_, i) => t.start + (i * span) / Math.max(1, n));
  }

  /** How much of piece `i` shows at `now` (0..1): a typewriter piece is there or not, a "letters" piece fades in. */
  function pieceAlpha(t, times, i, now) {
    const d = now - times[i];
    return clean(t).anim === "letters" ? Math.min(1, Math.max(0, d / LETTER_FADE)) : d >= 0 ? 1 : 0;
  }

  /**
   * How far down piece `i` sits at `now`, as a share of the frame's height (0 for the other kinds): "wave" moves
   * up and down over time with a phase that steps by piece, "bounce" drops in from above and settles with a
   * small bounce. The same sums as `pieceDy` in video-textanim.ts, so the export matches the preview.
   */
  function pieceDy(t, times, i, now) {
    const a = clean(t).anim;
    if (a !== "wave" && a !== "bounce") return 0;
    const d = now - times[i];
    if (d < 0) return 0;
    if (a === "wave") return -WAVE_AMP * Math.sin(2 * Math.PI * WAVE_FREQ * d + i * WAVE_PHASE_STEP);
    return -BOUNCE_DROP * Math.exp(-BOUNCE_DECAY * d) * Math.cos(2 * Math.PI * BOUNCE_FREQ * d);
  }

  /**
   * Cuts the lines of a drawn text into pieces: one per letter (a grapheme), grouped when there are more than MAX_PIECES.
   * `lines` are `{ text, x0, x1, y0, y1, rtl }` (the line's ink box in the picture, in pixels); `measure(s)` is the width
   * of a string as drawn. The first piece of a line reaches the picture's edge on its starting side and the last on the
   * other (so a box behind the text grows with it); lines are bands of the picture. Returns `[x, y, w, h]` in order.
   */
  function piecesOf(lines, measure, w, h) {
    const letters = lines.map((l) => (typeof Intl !== "undefined" && Intl.Segmenter ? [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(l.text)].map((x) => x.segment) : [...l.text]));
    const total = letters.reduce((n, a) => n + a.length, 0);
    const group = Math.max(1, Math.ceil(total / MAX_PIECES));
    const out = [];
    lines.forEach((l, li) => {
      const ls = letters[li];
      // Band: from the middle between the previous line and this one to the middle to the next (the first and last go to the edges).
      const top = li === 0 ? 0 : Math.round((lines[li - 1].y1 + l.y0) / 2), bottom = li === lines.length - 1 ? h : Math.round((l.y1 + lines[li + 1].y0) / 2);
      // Edges after k letters, measured from the line's starting side.
      const widthTo = (k) => (k ? measure(ls.slice(0, k).join("")) : 0);
      for (let a = 0; a < ls.length; a += group) {
        const b = Math.min(ls.length, a + group);
        const from = widthTo(a), to = widthTo(b);
        // Start of the line's ink and which way it runs.
        let xa, xb;
        if (l.rtl) { xa = l.x1 - to; xb = l.x1 - from; } else { xa = l.x0 + from; xb = l.x0 + to; }
        if (a === 0) { if (l.rtl) xb = w; else xa = 0; }
        if (b === ls.length) { if (l.rtl) xa = 0; else xb = w; }
        xa = Math.max(0, Math.min(w - 1, Math.round(xa))); xb = Math.max(xa + 1, Math.min(w, Math.round(xb)));
        out.push([xa, top, xb - xa, Math.max(1, bottom - top)]);
      }
    });
    return out;
  }

  globalThis.KTextAnim = { KINDS, SPEEDS, TRAVEL, TYPE_CPS, TYPE_SHARE, LETTER_FADE, MAX_PIECES, WAVE_AMP, WAVE_FREQ, WAVE_PHASE_STEP, BOUNCE_DROP, BOUNCE_FREQ, BOUNCE_DECAY, clean, seconds, at, isTyped, pieceTimes, pieceAlpha, pieceDy, piecesOf };
})();
