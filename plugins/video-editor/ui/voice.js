// The video editor's voice clean-up for one clip, as pure functions (no page, no clock). packages/core/src/video-voice.ts
// holds the export's copy of clean (a test keeps the two the same).
//
// A clip's `voice` is { n, r, s, l }: noise reduction (1 light, 2 strong), rumble cut (true), softer "s" sounds (true) and even level (true); no
// setting means untouched. FFmpeg does it in the export (afftdn, highpass, deesser, dynaudnorm); the player cannot, so the page
// shows a mark on the clip and a line saying "heard in the export".
(function () {
  "use strict";

  /** A safe voice setting from anything saved or sent: known fields only; off values dropped; `undefined` when empty. */
  function clean(given) {
    if (!given || typeof given !== "object") return undefined;
    const out = {};
    if (given.n === 1 || given.n === 2) out.n = given.n;
    if (given.r === true) out.r = true;
    if (given.s === true) out.s = true;
    if (given.l === true) out.l = true;
    return Object.keys(out).length ? out : undefined;
  }

  /** The setting with one field changed (a new object; the old one is not changed): `n` is 0, 1 or 2; `r`, `s` and `l` booleans. */
  function set(voice, name, value) {
    const v = { ...(voice ?? {}) };
    if (name === "n") { if (value === 1 || value === 2) v.n = value; else delete v.n; }
    else if (name === "r" || name === "s" || name === "l") { if (value === true) v[name] = true; else delete v[name]; }
    return clean(v);
  }

  /** The short mark shown on a clip with a clean-up ("" when untouched). */
  function mark(voice) {
    return clean(voice) ? "🎙" : "";
  }

  globalThis.KVoice = { clean, set, mark };
})();
