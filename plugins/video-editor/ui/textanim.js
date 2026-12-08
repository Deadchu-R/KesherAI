// The video editor's title animation as pure functions (no page, no clock): how a text comes in and goes out. Like
// CapCut's text "In / Out" animations and Premiere's Essential Graphics: fade (the default), none, rise (slides up in,
// away upward) and drop (slides down in, away downward), each fast, normal or slow. packages/core/src/video-textanim.ts
// holds the export's copy (a test keeps the two the same): FFmpeg fades the alpha and moves the overlay by the same maths.
(function () {
  "use strict";

  /** The animations one may choose; "fade" is also what an older text (with no `anim`) does. */
  const KINDS = ["fade", "none", "rise", "drop"];
  /** Seconds one way (in, and again out) for each speed; a short text gets at most a third of its time. */
  const SPEEDS = { fast: 0.12, normal: 0.25, slow: 0.5 };
  /** How far a sliding text travels, as a share of the frame's height. */
  const TRAVEL = 0.05;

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
    return { opacity: Math.min(p, q), dy };
  }

  globalThis.KTextAnim = { KINDS, SPEEDS, TRAVEL, clean, seconds, at };
})();
