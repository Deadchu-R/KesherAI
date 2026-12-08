// The video editor's audio ducking, as pure functions (no page, no clock): how far the music is lowered under the voice
// (depth, dB) and how loud the voice has to be (threshold, dB). packages/core/src/video-duck.ts holds the export's copy
// (a test keeps the two the same). The player lowers the music by `gain(depth)` while a transcript line is spoken; the
// export's side-chain compressor listens to the real voice level, so the threshold acts there.
(function () {
  "use strict";

  const RANGE = { depth: { min: 3, max: 30, def: 10 }, threshold: { min: -50, max: -10, def: -30 } };
  const round1 = (x) => Math.round(x * 10) / 10;

  /** Both numbers from anything saved or sent: finite, in range, missing ones at the default. */
  function clean(given) {
    const g = given && typeof given === "object" ? given : {};
    const pick = (n) => (typeof g[n] === "number" && Number.isFinite(g[n]) ? round1(Math.min(RANGE[n].max, Math.max(RANGE[n].min, g[n]))) : RANGE[n].def);
    return { depth: pick("depth"), threshold: pick("threshold") };
  }

  /** The multiplier the player gives the music while the voice is on. */
  function gain(depth) {
    return 10 ** (-clean({ depth }).depth / 20);
  }

  globalThis.KDuck = { RANGE, clean, gain };
})();
