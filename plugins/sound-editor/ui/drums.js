// A built-in drum kit for the sound editor, made from synthesis (no samples, no model, no download): kick, snare,
// side stick, clap, hi-hats, toms, crash, ride and cowbell, laid on the General MIDI drum notes (36 = kick, 38 = snare,
// 42 = closed hat ...) so a drum part from any MIDI file plays right. `renderDrums` turns roll notes into a mono
// track like `renderSynth` does (same note format, same mixer track), and `renderRoll` picks the synth or the kit by
// the roll's "wave". Pure and deterministic (the noise is seeded), so it runs in the page, a worker or a test.
// The tests (packages/core/src/sound-drums.test.ts) run this same file.
import { cleanNotes, lengthBeats } from "./synth.js";

/** The roll's "wave" value that means the drum kit. */
export const DRUMS = "drums";

/** The rows the roll shows for drums: General MIDI percussion from B-flat 1 (35) up to B3 (59). */
export const DRUM_RANGE = { low: 35, high: 59 };

/** Which drum each General MIDI note is (35-59); notes outside the kit are silent. */
export const DRUM_KINDS = {
  35: "kick", 36: "kick", 37: "stick", 38: "snare", 39: "clap", 40: "snare",
  41: "tomL", 42: "hat", 43: "tomL", 44: "hat", 45: "tomM", 46: "openHat", 47: "tomM", 48: "tomH", 49: "crash", 50: "tomH",
  51: "ride", 52: "crash", 53: "ride", 54: "tamb", 55: "crash", 56: "cowbell", 57: "crash", 58: "tamb", 59: "ride",
};

const LABELS = {
  35: "Kick 2", 36: "Kick", 37: "Stick", 38: "Snare", 39: "Clap", 40: "Snare 2", 41: "Tom L", 42: "Hat", 43: "Tom L2", 44: "Hat pedal",
  45: "Tom M", 46: "Open hat", 47: "Tom M2", 48: "Tom H", 49: "Crash", 50: "Tom H2", 51: "Ride", 52: "China", 53: "Ride bell",
  54: "Tamb", 55: "Splash", 56: "Cowbell", 57: "Crash 2", 58: "Vibra", 59: "Ride 2",
};

/** The short name of a drum row (empty outside 35-59). */
export const drumLabel = (note) => LABELS[note] ?? "";

/** A tiny seeded noise source (same sound every time; no Math.random). Returns numbers in [-1, 1). */
function noise(seed) {
  let s = seed >>> 0 || 1;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2147483648 - 1; };
}

/** The sound of one drum hit at full velocity, mono, `rate` Hz; `note` tunes the toms. */
function hit(kind, note, rate) {
  const len = (sec) => new Float32Array(Math.max(1, Math.round(sec * rate)));
  const exp = (t, tau) => Math.exp(-t / tau);
  const rnd = noise(note * 7919 + kind.length);
  switch (kind) {
    case "kick": {
      const out = len(0.45);
      let ph = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate, f = 45 + 110 * exp(t, 0.035); // a fast drop from about 155 Hz to 45 Hz
        ph += (2 * Math.PI * f) / rate;
        out[i] = (Math.sin(ph) * exp(t, 0.13) + (t < 0.004 ? rnd() * 0.5 : 0)) * 0.95;
      }
      return out;
    }
    case "snare": {
      const out = len(0.28);
      let lp = 0, ph = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate, w = rnd();
        lp += 0.35 * (w - lp);
        ph += (2 * Math.PI * (185 - 45 * Math.min(1, t * 20))) / rate;
        out[i] = (w - lp) * exp(t, 0.055) * 0.7 + Math.sin(ph) * exp(t, 0.045) * 0.55;
      }
      return out;
    }
    case "stick": {
      const out = len(0.06);
      for (let i = 0; i < out.length; i++) { const t = i / rate; out[i] = (Math.sin(2 * Math.PI * 1700 * t) * 0.6 + rnd() * 0.25) * exp(t, 0.008); }
      return out;
    }
    case "clap": {
      const out = len(0.3);
      let lp = 0, hp = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate, w = rnd();
        lp += 0.5 * (w - lp);
        const band = lp - hp; hp += 0.08 * (lp - hp); // a band of the noise, about 1-4 kHz
        // Three quick slaps 11 ms apart, then a tail.
        const env = t < 0.033 ? exp(t % 0.011, 0.003) : exp(t - 0.033, 0.07);
        out[i] = band * 2.2 * env;
      }
      return out;
    }
    case "hat": case "openHat": case "tamb": {
      const open = kind === "openHat", out = len(open ? 0.45 : kind === "tamb" ? 0.16 : 0.07), tau = open ? 0.1 : kind === "tamb" ? 0.04 : 0.016;
      let a = 0, b = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate, w = rnd(), hp = w - a; a = w; // first difference: no lows
        const hp2 = hp - b; b = hp; // second difference: brighter still
        out[i] = hp2 * 0.5 * exp(t, tau);
      }
      return out;
    }
    case "tomL": case "tomM": case "tomH": {
      const base = { tomL: 85, tomM: 120, tomH: 165 }[kind] * Math.pow(2, ((note % 2) * 0.12)), out = len(0.4);
      let ph = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        ph += (2 * Math.PI * (base + base * 0.6 * exp(t, 0.05))) / rate;
        out[i] = Math.sin(ph) * exp(t, 0.14) * 0.9;
      }
      return out;
    }
    case "crash": case "ride": {
      const ride = kind === "ride", out = len(ride ? 0.9 : 1.6), tau = ride ? 0.22 : 0.45;
      const parts = [205, 303, 369, 522, 540, 800].map((f) => f * (ride ? 1.9 : 1.4));
      let a = 0;
      for (let i = 0; i < out.length; i++) {
        const t = i / rate, w = rnd(), hp = w - a; a = w;
        let m = 0;
        for (const f of parts) m += Math.sign(Math.sin(2 * Math.PI * f * t)); // a metallic cluster of square waves
        out[i] = (hp * (ride ? 0.12 : 0.35) + (m / parts.length) * (ride ? 0.28 : 0.14)) * exp(t, tau);
      }
      return out;
    }
    default: { // cowbell: two detuned squares through a short decay
      const out = len(0.3);
      for (let i = 0; i < out.length; i++) {
        const t = i / rate;
        out[i] = 0.35 * (Math.sign(Math.sin(2 * Math.PI * 562 * t)) + Math.sign(Math.sin(2 * Math.PI * 845 * t))) * (exp(t, 0.012) * 0.7 + exp(t, 0.12) * 0.3);
      }
      return out;
    }
  }
}

/**
 * Renders drum notes to one mono track: every note is a one-shot hit (its length is ignored, as with a real kit)
 * scaled by its velocity; hits at one moment are summed and the result never passes full scale.
 *
 * @param notes - Roll notes ({ at, len, note, vel }, beats and General MIDI drum notes; others are silent).
 * @param o - { bpm (20-300), rate (Hz), gain (0-1) }, all optional.
 * @returns { samples: [Float32Array], at: 0 }, ready to be a mixer track.
 */
export function renderDrums(notes, o = {}) {
  const bpm = Math.min(300, Math.max(20, o.bpm ?? 120)), rate = o.rate ?? 44100, gain = Math.min(1, Math.max(0, o.gain ?? 0.7)), sec = 60 / bpm;
  const list = cleanNotes(notes).filter((n) => DRUM_KINDS[n.note]);
  if (!list.length) return { samples: [new Float32Array(0)], at: 0 };
  const cache = new Map(), voice = (n) => {
    const key = `${DRUM_KINDS[n.note]}:${n.note}`;
    if (!cache.has(key)) cache.set(key, hit(DRUM_KINDS[n.note], n.note, rate));
    return cache.get(key);
  };
  const tail = Math.max(...list.map((n) => voice(n).length));
  const out = new Float32Array(Math.ceil(lengthBeats(list) * sec * rate) + tail + 1);
  for (const n of list) {
    const v = voice(n), start = Math.round(n.at * sec * rate), k = gain * n.vel;
    for (let i = 0; i < v.length && start + i < out.length; i++) out[start + i] += v[i] * k;
  }
  for (let i = 0; i < out.length; i++) out[i] = Math.tanh(out[i]); // a soft limit: a busy bar saturates instead of clipping
  return { samples: [out], at: 0 };
}

/**
 * Renders a roll with the kit when its wave is "drums", with the synth (renderSynth) otherwise; one call for every
 * page that plays or exports a roll.
 *
 * @param render - synth.js's `renderSynth`.
 * @param notes - Roll notes.
 * @param o - { wave, bpm, rate, ... } (see renderSynth, renderDrums).
 */
export function renderRoll(render, notes, o = {}) {
  return o.wave === DRUMS ? renderDrums(notes, o) : render(notes, o);
}
