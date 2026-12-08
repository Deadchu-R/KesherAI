// The video editor's marked quiet parts, as pure functions (no page, no clock), so the same code runs in the editor and
// in a test (packages/core/src/video-quiet.test.ts).
//
// "Cut quiet parts" does not delete: it MARKS each quiet stretch. A mark is { id, a, b, on } in seconds of the SOURCE file,
// so a mark keeps its place when other stretches are deleted (the clips move, the source time does not). `on` is whether
// it is selected for "delete selected". A mark is shown only while its stretch is still in the edit (`kept`), so an undo
// that brings the stretch back brings the mark back with its selection. Nothing here touches the clips except `cut`.
(function () {
  "use strict";

  /** Shortest piece of a clip that is worth keeping after a cut (seconds). */
  const MIN_PIECE = 0.1;

  /**
   * Makes the marks for detected stretches: sorted, each selected, ids from `firstId` up.
   * @param {Array<[number, number]>} ranges quiet stretches in source seconds
   * @param {number} firstId the id of the first mark
   */
  function make(ranges, firstId) {
    return [...ranges].sort((x, y) => x[0] - y[0]).map(([a, b], i) => ({ id: firstId + i, a, b, on: true }));
  }

  /**
   * Adds marks for more stretches (e.g. the pauses found in a transcript) to the marks already there. A stretch that
   * overlaps an existing mark by more than 0.05 s is skipped, so marking twice never doubles a mark and keeps the user's
   * ticks. New marks start selected; the result is sorted by time.
   * @param {Array<{id:number,a:number,b:number,on:boolean}>} marks the marks now
   * @param {Array<[number, number]>} ranges stretches in source seconds
   * @param {number} firstId the id of the first new mark
   */
  function merge(marks, ranges, firstId) {
    const fresh = ranges.filter(([a, b]) => b > a && !marks.some((m) => m.a < b - 0.05 && m.b > a + 0.05));
    return [...marks, ...make(fresh, firstId)].sort((x, y) => x.a - y.a);
  }

  /** The marks still in the edit. `kept(a, b)` tells whether a source stretch is still in some clip. */
  const visible = (marks, kept) => marks.filter((m) => kept(m.a, m.b));

  /** Flips one mark's selection; the other marks are left as they are (a new list, the old one is not changed). */
  const toggle = (marks, id) => marks.map((m) => (m.id === id ? { ...m, on: !m.on } : m));

  /** Selects (`on` true) or deselects every mark. */
  const setAll = (marks, on) => marks.map((m) => ({ ...m, on }));

  /** The selected marks that are still in the edit, in time order. */
  const selected = (marks, kept) => visible(marks, kept).filter((m) => m.on);

  /**
   * Cuts a stretch of the source out of every clip it falls in; the rest of each clip stays, in its place. A clip of an
   * added file (`isAdded`) is never touched. Returns the new clip list, or the same one when nothing would be left.
   * @param {Array<{id:number, from:number, to:number}>} clips
   * @param {number} a start of the stretch (source seconds)
   * @param {number} b end of the stretch
   * @param {(c: object) => boolean} isAdded whether a clip belongs to an added file, not the opened video
   * @param {() => number} newId gives an id for each new piece
   */
  function cut(clips, a, b, isAdded, newId) {
    const next = [];
    for (const c of clips) {
      if (isAdded(c) || b <= c.from || a >= c.to) { next.push(c); continue; }
      if (a - c.from >= MIN_PIECE) next.push({ ...c, id: newId(), from: c.from, to: a });
      if (c.to - b >= MIN_PIECE) next.push({ ...c, id: newId(), from: b, to: c.to });
    }
    return next.length ? next : clips;
  }

  /**
   * Where each visible mark sits on the edit's timeline: one piece per clip it falls in (a mark spanning two clips gives
   * two pieces), in edit seconds after each clip's speed. After a delete the later marks move up by what was removed.
   * @returns {Array<{id:number, on:boolean, start:number, end:number}>}
   */
  function layout(marks, clips, isAdded) {
    const out = [];
    let at = 0;
    for (const c of clips) {
      const speed = c.speed ?? 1;
      if (!isAdded(c)) {
        for (const m of marks) {
          const a = Math.max(m.a, c.from), b = Math.min(m.b, c.to);
          if (b - a > 0.05) out.push({ id: m.id, on: m.on, start: at + (a - c.from) / speed, end: at + (b - c.from) / speed });
        }
      }
      at += (c.to - c.from) / speed;
    }
    return out;
  }

  globalThis.KQuiet = { make, merge, visible, toggle, setAll, selected, cut, layout };
})();
