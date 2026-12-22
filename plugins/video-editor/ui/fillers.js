// The video editor's filler words (um, uh, אהה, אמממ), found in whisper's word times, as pure functions (no page, no
// clock), so the same code runs in the editor and in a test (packages/core/src/video-fillers.test.ts). The stretches
// are marked like the quiet ones (quiet.js) and the user deletes them.
(function () {
  "use strict";

  /** Whole-word fillers once punctuation and case are gone; stretched spellings (ummm, אממממ) are matched too. */
  const EN = /^(?:u+h+m*|u+m+|e+r+m*|e+h+m*|a+h+m+|h+m+|m+h*m+)$/;
  const HE = /^(?:א+[הם]+|אמ+|המ+|הממ+|עע+)$/;

  /** A word as typed by whisper, without punctuation, brackets and case. */
  function clean(text) {
    return String(text || "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  }

  /** Whether one word is a filler. */
  function isFiller(text) {
    const w = clean(text);
    return !!w && w.length <= 8 && (EN.test(w) || HE.test(w));
  }

  /**
   * The stretches of the fillers, [start, end] in source seconds, in order. Fillers that touch (within `gap`) are one stretch.
   * @param {Array<{words?: Array<{start:number,end:number,text:string}>}>} parts the transcript (video.transcript)
   * @param {number} [gap] seconds under which two fillers in a row are joined
   */
  function ranges(parts, gap = 0.15) {
    const out = [];
    for (const p of parts || []) {
      for (const w of p.words || []) {
        if (!(w.end > w.start) || !isFiller(w.text)) continue;
        const last = out[out.length - 1];
        if (last && w.start - last[1] <= gap) last[1] = w.end;
        else out.push([Math.round(w.start * 1000) / 1000, Math.round(w.end * 1000) / 1000]);
      }
    }
    return out;
  }

  /** The words of a transcript as one flat list (for cutting by word), each with its part's index. */
  function flat(parts) {
    const out = [];
    (parts || []).forEach((p, i) => (p.words || []).forEach((w) => out.push({ start: w.start, end: w.end, text: w.text, part: i })));
    return out;
  }

  /** The stretch to cut for words `i` to `j` (inclusive) of `flat`'s list, or null when they are not a real stretch. */
  function wordSpan(words, i, j) {
    const a = words[Math.min(i, j)], b = words[Math.max(i, j)];
    return a && b && b.end > a.start ? [a.start, b.end] : null;
  }

  const api = { isFiller, ranges, flat, wordSpan };
  globalThis.KFillers = api;
})();
