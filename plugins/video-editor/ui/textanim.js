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
  /** How far a wave piece moves, as a share of the frame's height. */
  const WAVE_TRAVEL = 0.02;
  /** The wave's period in seconds, by speed. */
  const WAVE_PERIOD = { fast: 0.6, normal: 1.2, slow: 2.4 };
  /** How long a bounce piece takes to drop in, by speed. */
  const BOUNCE_SECONDS = { fast: 0.18, normal: 0.35, slow: 0.7 };
  /** How far a bounce piece drops from, as a share of the frame's height. */
  const BOUNCE_TRAVEL = 0.06;
  /** The bounce's overshoot: the piece settles past its place by this share of the drop, then comes back. */
  const BOUNCE_OVERSHOOT = 0.25;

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
    // A typed text has no fade in (its letters come one by one), only the way out.
    return { opacity: Math.min(isTyped(t) ? (now >= t.start ? 1 : 0) : p, q), dy };
  }

  /** Whether the text types itself in (typewriter or letter by letter). */
  const isTyped = (t) => { const a = clean(t).anim; return a === "type" || a === "letters"; };

  /** Whether the animation moves each piece on its own (wave or bounce). */
  const isPerPiece = (t) => { const a = clean(t).anim; return a === "wave" || a === "bounce"; };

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
   * Where piece `i` sits at `now` for the per-piece kinds: `dy` how far down from its place, as a share of the
   * frame's height, and `alpha` how much of it shows (0..1). The export's `pieceOffset` does the same maths.
   */
  function pieceOffset(t, times, i, now) {
    const c = clean(t);
    const t0 = times[i];
    if (t0 === undefined) return { dy: 0, alpha: 0 };
    if (c.anim === "wave") {
      const period = WAVE_PERIOD[c.animSpeed ?? "normal"];
      const phase = (2 * Math.PI * (now - t0)) / period - i * (2 * Math.PI / Math.max(1, times.length));
      return { dy: WAVE_TRAVEL * Math.sin(phase), alpha: now >= t0 ? 1 : 0 };
    }
    if (c.anim === "bounce") {
      const d = BOUNCE_SECONDS[c.animSpeed ?? "normal"];
      const p = Math.min(1, Math.max(0, (now - t0) / d));
      if (p >= 1) return { dy: 0, alpha: 1 };
      const overshoot = BOUNCE_OVERSHOOT * Math.sin(Math.PI * p) * (1 - p);
      return { dy: BOUNCE_TRAVEL * (Math.pow(1 - p, 3) - overshoot), alpha: Math.min(1, Math.max(0, p * 2)) };
    }
    return { dy: 0, alpha: 1 };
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

  globalThis.KTextAnim = { KINDS, SPEEDS, TRAVEL, TYPE_CPS, TYPE_SHARE, LETTER_FADE, MAX_PIECES, WAVE_TRAVEL, WAVE_PERIOD, BOUNCE_SECONDS, BOUNCE_TRAVEL, BOUNCE_OVERSHOOT, clean, seconds, at, isTyped, isPerPiece, pieceTimes, pieceAlpha, pieceOffset, piecesOf };
})();
