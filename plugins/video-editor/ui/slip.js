// The video editor's slip and slide edits, as pure functions (no page, no clock). A clip is { from, to, speed? } in
// seconds of its source (`sourceLength`, when known, is how long that source is); the clips play one after the other.
// Slip moves a clip's in and out inside its source, the clip stays where it is and as long as it was. Slide moves a
// clip along the timeline and trims its neighbours (the one before ends later or earlier, the one after starts later
// or earlier) so the total length stays the same. Both return a new list and never change the one given; `dt` is in
// seconds as played, and the answer is clamped (slip to the source, slide so no neighbour goes under one frame).
(function () {
  "use strict";

  const FRAME = 1 / 30;
  const round3 = (x) => Math.round(x * 1000) / 1000;
  const speedOf = (c) => c.speed ?? 1;
  const played = (c) => (c.to - c.from) / speedOf(c);
  const room = (c) => (typeof c.sourceLength === "number" ? c.sourceLength : Infinity);

  /** Slips clip `i` by `dt` played seconds (later material for a positive dt), clamped to 0..sourceLength. */
  function slip(clips, i, dt, sourceLength) {
    if (!Array.isArray(clips) || !clips[i] || !Number.isFinite(dt)) return clips ? clips.map((c) => ({ ...c })) : [];
    const c = clips[i];
    const max = Number.isFinite(sourceLength) ? sourceLength : room(c);
    const d = Math.min(max - c.to, Math.max(-c.from, dt * speedOf(c)));
    return clips.map((x, j) => (j === i ? { ...x, from: round3(c.from + d), to: round3(c.to + d) } : { ...x }));
  }

  /** Slides clip `i` by `dt` played seconds (later for a positive dt); the total length stays the same. */
  function slide(clips, i, dt) {
    if (!Array.isArray(clips) || !clips[i] || !Number.isFinite(dt)) return clips ? clips.map((c) => ({ ...c })) : [];
    const prev = clips[i - 1], next = clips[i + 1];
    // Later: the one before grows (up to its source), the one after shrinks (to one frame). Earlier: the other way.
    let d = dt;
    if (d > 0) {
      d = Math.min(d, next ? played(next) - FRAME : 0, prev ? (room(prev) - prev.to) / speedOf(prev) : 0);
    } else {
      d = Math.max(d, prev ? FRAME - played(prev) : 0, next ? -next.from / speedOf(next) : 0);
    }
    if (!(Math.abs(d) > 0)) return clips.map((c) => ({ ...c }));
    return clips.map((x, j) => {
      if (j === i - 1) return { ...x, to: round3(x.to + d * speedOf(x)) };
      if (j === i + 1) return { ...x, from: round3(x.from + d * speedOf(x)) };
      return { ...x };
    });
  }

  globalThis.KSlip = { FRAME, slip, slide };
})();
