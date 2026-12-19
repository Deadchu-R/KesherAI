// The video editor's word-level editing, as pure functions (no page, no clock), so the same code runs in the editor and
// in a test (packages/core/src/video-words.test.ts).
//
// Whisper gives each transcript line its words with times ({ start, end, text } in seconds of the SOURCE file; the
// editor asks for them in "video.transcript"). Here: which words are filler sounds ("um", "uh", "אממ", "אה"), the
// stretches to cut for chosen words (next words joined into one stretch, so one cut, no tiny pieces left between), and
// the stretches for all the filler words, which the editor MARKS (quiet.js) for the user to review before deleting.
(function () {
  "use strict";

  /** Filler sounds in English: um, umm, uh, uhm, er, erm, ah, eh, hm, hmm, mm. */
  const EN = /^(u+m+|u+h+m*|e+r+m*|a+h+|e+h+|h+m+|m{2,})$/;
  /** Filler sounds in Hebrew: אמ, אממ, אה, אהה, אהם, ממ, מממ (a final ם, as in "אם", is a word, so it is not one). */
  const HE = /^(א+מ+|א+ה+ם?|מ{2,})$/;

  /** A word as it is compared: lower case, without punctuation, brackets or spaces around it ("Um," and "[um]" are "um"). */
  const bare = (text) => String(text ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

  /** Whether a word is only a filler sound. */
  const isFiller = (text) => {
    const w = bare(text);
    return !!w && (EN.test(w) || HE.test(w));
  };

  /**
   * Every timed word of the transcript, in time order, each with its line (`line`) and place in the line (`i`). Lines
   * without word times give none; a word with no length or bad times is skipped.
   * @param {Array<{start:number,end:number,text:string,words?:Array<{start:number,end:number,text:string}>}>} parts
   */
  function allWords(parts) {
    const out = [];
    (parts ?? []).forEach((p, line) => {
      (Array.isArray(p.words) ? p.words : []).forEach((w, i) => {
        const start = Number(w.start), end = Number(w.end);
        if (Number.isFinite(start) && Number.isFinite(end) && end > start) out.push({ line, i, start, end, text: String(w.text ?? "") });
      });
    });
    return out.sort((x, y) => x.start - y.start);
  }

  /** A word's key, to remember which words the user chose: "line:index". */
  const key = (w) => `${w.line}:${w.i}`;

  /**
   * The stretches to cut for a list of words: sorted, and words closer than `gap` seconds joined into one stretch, so
   * a cut of three words in a row is one cut and leaves no tiny piece between them.
   * @param {Array<{start:number,end:number}>} words
   * @param {number} [gap] the most time between two words that are still joined (seconds)
   * @returns {Array<[number, number]>}
   */
  function ranges(words, gap = 0.15) {
    const out = [];
    for (const w of [...words].sort((x, y) => x.start - y.start)) {
      const last = out[out.length - 1];
      if (last && w.start - last[1] <= gap) last[1] = Math.max(last[1], w.end);
      else out.push([w.start, w.end]);
    }
    return out;
  }

  /** The stretches of the words the user chose (`chosen` is a Set of `key`s). */
  const chosenRanges = (parts, chosen) => ranges(allWords(parts).filter((w) => chosen.has(key(w))));

  /** The stretches of every filler word, ready to be marked (quiet.js `merge`). */
  const fillerRanges = (parts) => ranges(allWords(parts).filter((w) => isFiller(w.text)));

  globalThis.KWords = { bare, isFiller, allWords, key, ranges, chosenRanges, fillerRanges };
})();
