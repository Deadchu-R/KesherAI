// The sound editor's project file (Audacity's .aup3, Reaper's .rpp, Ableton's .als in spirit): the sound, every track with its
// effects and its volume / pan curves, and the master bus settings with its curves, in ONE file, so a mix can be closed and
// opened again (tracks, lanes and bus were in memory only). Pure logic: no DOM, no audio, so it is tested without a browser.
// Format ".ksnd": the six bytes "KSND1\n", a 32-bit little-endian length of the JSON header, the JSON header, then the
// samples of every channel as 32-bit floats (little-endian) in the order the header lists them. The reader trusts nothing: it
// checks every declared size against the bytes it really has before it allocates, and caps tracks, channels and text.
// Curves are returned as they are in the file; the editor cleans them (automation.js `cleanAuto` / `cleanBus`) like any input.

/* global TextEncoder, TextDecoder */
const MAGIC = "KSND1\n";
/** Limits of the reader (a hostile or damaged file cannot use up the page). */
export const PROJECT_LIMITS = { header: 1024 * 1024, tracks: 64, channels: 2, bytes: 1024 * 1024 * 1024, fx: 32 };
const RATE_MIN = 8000, RATE_MAX = 192000;

const txt = (v, max) => String(v ?? "").slice(0, max);
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const int = (v, lo, hi, d) => Math.round(num(v, lo, hi, d));

/**
 * Writes a project.
 *
 * @param p - `{ name, rate, chans: Float32Array[], master, limitOn, ceilingDb, releaseMs, busWidth, busChorus, busAuto, layers }`; a layer is
 *   `{ id, name, samples: Float32Array[], src?: Float32Array[], fx?: string[], at, muted, solo, gain, pan, auto }`. A layer's
 *   `src` (its sound before the effects) is saved only when it is not the same arrays as `samples`.
 * @returns The file's bytes.
 */
export function packProject(p) {
  const cap = (list) => (list ?? []).slice(0, PROJECT_LIMITS.channels); // the reader takes at most this many channels
  const chans = cap(p.chans);
  const head = {
    v: 1, name: txt(p.name, 120), rate: int(p.rate, RATE_MIN, RATE_MAX, 44100), channels: chans.length, length: chans[0]?.length ?? 0,
    master: num(p.master, 0, 4, 1), limitOn: !!p.limitOn, ceilingDb: num(p.ceilingDb, -24, 0, -1), releaseMs: num(p.releaseMs, 10, 500, 80), busWidth: num(p.busWidth, 0, 2, 1), busChorus: num(p.busChorus, 0, 1, 0),
    ...(p.busAuto ? { busAuto: p.busAuto } : {}),
    layers: (p.layers ?? []).slice(0, PROJECT_LIMITS.tracks).map((l) => {
      const same = !l.src || l.src === l.samples || (l.src[0] === l.samples[0]);
      return {
        id: int(l.id, 0, 1e9, 0), name: txt(l.name, 120), channels: cap(l.samples).length, length: l.samples[0]?.length ?? 0, srcSame: same,
        at: int(l.at, 0, 2 ** 31, 0), muted: !!l.muted, solo: !!l.solo,
        ...(l.gain !== undefined ? { gain: num(l.gain, 0, 4, 1) } : {}), ...(l.pan !== undefined ? { pan: num(l.pan, -1, 1, 0) } : {}),
        fx: (l.fx ?? []).slice(0, PROJECT_LIMITS.fx).map((f) => txt(f, 40)),
        ...(l.auto ? { auto: l.auto } : {}),
      };
    }),
  };
  const arrays = [...chans];
  head.layers.forEach((_, i) => { const l = p.layers[i]; arrays.push(...cap(l.samples)); if (!head.layers[i].srcSame) arrays.push(...cap(l.src)); });
  const enc = new TextEncoder(), json = enc.encode(JSON.stringify(head));
  const dataBytes = arrays.reduce((n, a) => n + a.length * 4, 0);
  const out = new Uint8Array(MAGIC.length + 4 + json.length + dataBytes);
  out.set(enc.encode(MAGIC), 0);
  new DataView(out.buffer).setUint32(MAGIC.length, json.length, true);
  out.set(json, MAGIC.length + 4);
  let at = MAGIC.length + 4 + json.length;
  for (const a of arrays) { out.set(new Uint8Array(a.buffer, a.byteOffset, a.length * 4), at); at += a.length * 4; }
  return out;
}

/**
 * Reads a project; throws an Error with a plain message for anything that is not a good file.
 *
 * @param bytes - The file's bytes (Uint8Array).
 * @returns The project, in the shape {@link packProject} takes (each layer has `src`, equal to `samples` when none was saved).
 */
export function unpackProject(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < MAGIC.length + 4) throw new Error("Not a sound project.");
  if (bytes.length > PROJECT_LIMITS.bytes) throw new Error("The project is too big.");
  if (new TextDecoder().decode(bytes.subarray(0, MAGIC.length)) !== MAGIC) throw new Error("Not a sound project.");
  const hl = new DataView(bytes.buffer, bytes.byteOffset, bytes.length).getUint32(MAGIC.length, true);
  if (hl > PROJECT_LIMITS.header || MAGIC.length + 4 + hl > bytes.length) throw new Error("The project is damaged.");
  let h;
  try { h = JSON.parse(new TextDecoder().decode(bytes.subarray(MAGIC.length + 4, MAGIC.length + 4 + hl))); } catch { throw new Error("The project is damaged."); }
  if (!h || h.v !== 1 || !Array.isArray(h.layers) || h.layers.length > PROJECT_LIMITS.tracks) throw new Error("The project is damaged.");
  let at = MAGIC.length + 4 + hl;
  /** Reads `n` channels of `len` samples, after checking they are really in the file. */
  const take = (n, len) => {
    const nn = int(n, 0, PROJECT_LIMITS.channels, 0), ll = int(len, 0, 2 ** 31, 0);
    if (nn * ll * 4 > bytes.length - at) throw new Error("The project is damaged.");
    const list = [];
    for (let i = 0; i < nn; i++) {
      list.push(new Float32Array(bytes.buffer.slice(bytes.byteOffset + at, bytes.byteOffset + at + ll * 4)));
      at += ll * 4;
    }
    return list;
  };
  const chans = take(h.channels, h.length);
  const layers = h.layers.map((l) => {
    if (!l || typeof l !== "object") throw new Error("The project is damaged.");
    const samples = take(l.channels, l.length);
    const src = l.srcSame === false ? take(l.channels, l.length) : samples;
    return {
      id: int(l.id, 0, 1e9, 0), name: txt(l.name, 120), samples, src, at: int(l.at, 0, 2 ** 31, 0), muted: !!l.muted, solo: !!l.solo,
      ...(l.gain !== undefined ? { gain: num(l.gain, 0, 4, 1) } : {}), ...(l.pan !== undefined ? { pan: num(l.pan, -1, 1, 0) } : {}),
      fx: Array.isArray(l.fx) ? l.fx.slice(0, PROJECT_LIMITS.fx).map((f) => txt(f, 40)) : [],
      ...(l.auto && typeof l.auto === "object" ? { auto: l.auto } : {}),
    };
  });
  return {
    name: txt(h.name, 120) || "sound", rate: int(h.rate, RATE_MIN, RATE_MAX, 44100), chans, layers,
    master: num(h.master, 0, 4, 1), limitOn: !!h.limitOn, ceilingDb: num(h.ceilingDb, -24, 0, -1), releaseMs: num(h.releaseMs, 10, 500, 80), busWidth: num(h.busWidth, 0, 2, 1), busChorus: num(h.busChorus, 0, 1, 0),
    ...(h.busAuto && typeof h.busAuto === "object" ? { busAuto: h.busAuto } : {}),
  };
}
