// Exact frames for the video editor with WebCodecs (docs/RESEARCH_LOG.md → editors: "WebCodecs decode"): the page
// reads an H.264 MP4's sample table itself, finds the key frame before a moment, decodes from there and shows the one
// frame wanted, so a paused scrub lands on the exact frame instead of wherever <video> seeking stops. No library, no
// network: the bytes are the ones the editor already holds. Everything the browser provides (VideoDecoder,
// EncodedVideoChunk, the clock) is passed in, so the same code runs in a test. A file this cannot read (other codec,
// fragmented MP4, no WebCodecs) gives `null` and the editor keeps using <video>, as before.
(function () {
  "use strict";

  const MAX_SAMPLES = 2_000_000;
  const MAX_DEPTH = 8;

  const u32 = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const u64 = (b, o) => u32(b, o) * 4294967296 + u32(b, o + 4);
  const tag = (b, o) => String.fromCharCode(b[o], b[o + 1], b[o + 2], b[o + 3]);

  /** The boxes between `from` and `to` in `b`: { type, start (of the payload), end }. Stops at a box that does not fit. */
  function boxes(b, from, to) {
    const out = [];
    let o = from;
    while (o + 8 <= to) {
      let size = u32(b, o);
      let head = 8;
      if (size === 1 && o + 16 <= to) { size = u64(b, o + 8); head = 16; }
      else if (size === 0) size = to - o;
      if (size < head || o + size > to) break;
      out.push({ type: tag(b, o + 4), start: o + head, end: o + size });
      o += size;
    }
    return out;
  }

  /** Every box of one type below `from..to`, walking only through the container boxes (depth limited). */
  function find(b, from, to, path, depth = 0) {
    if (depth > MAX_DEPTH) return [];
    const hits = [];
    for (const bx of boxes(b, from, to)) {
      if (bx.type === path[0]) {
        if (path.length === 1) hits.push(bx);
        else hits.push(...find(b, bx.start, bx.end, path.slice(1), depth + 1));
      }
    }
    return hits;
  }

  /**
   * The first H.264 video track of an MP4 (whole file in `bytes`, a Uint8Array) as
   * { codec, description, width, height, duration, samples }, or null when it is not one this can decode.
   * `samples` are in decode order: { offset, size, dts, cts (both in seconds), key }.
   */
  function parseMp4(bytes) {
    try {
      if (!(bytes instanceof Uint8Array) || bytes.length < 16) return null;
      const moov = boxes(bytes, 0, bytes.length).find((x) => x.type === "moov");
      if (!moov) return null;
      for (const trak of find(bytes, moov.start, moov.end, ["trak"])) {
        const t = readTrack(bytes, trak);
        if (t) return t;
      }
    } catch { /* a broken file is "not readable here" */ }
    return null;
  }

  function readTrack(b, trak) {
    const hdlr = find(b, trak.start, trak.end, ["mdia", "hdlr"])[0];
    if (!hdlr || tag(b, hdlr.start + 8) !== "vide") return null;
    const mdhd = find(b, trak.start, trak.end, ["mdia", "mdhd"])[0];
    if (!mdhd) return null;
    const v1 = b[mdhd.start] === 1;
    const scale = u32(b, mdhd.start + (v1 ? 20 : 12));
    if (!scale) return null;
    const stbl = find(b, trak.start, trak.end, ["mdia", "minf", "stbl"])[0];
    if (!stbl) return null;
    const one = (type) => boxes(b, stbl.start, stbl.end).find((x) => x.type === type);

    // Sample description: only plain H.264 ("avc1" / "avc3" with an avcC) is read.
    const stsd = one("stsd");
    const entry = stsd && boxes(b, stsd.start + 8, stsd.end)[0];
    if (!entry || (entry.type !== "avc1" && entry.type !== "avc3")) return null;
    const avcC = boxes(b, entry.start + 78, entry.end).find((x) => x.type === "avcC");
    if (!avcC || avcC.end - avcC.start < 7) return null;
    const hex = (n) => b[avcC.start + n].toString(16).padStart(2, "0");
    const width = (b[entry.start + 24] << 8) | b[entry.start + 25];
    const height = (b[entry.start + 26] << 8) | b[entry.start + 27];

    const stsz = one("stsz"), stts = one("stts"), stsc = one("stsc"), stco = one("stco") || one("co64");
    if (!stsz || !stts || !stsc || !stco) return null;
    const wide = stco.type === "co64";
    const fixed = u32(b, stsz.start + 4), count = u32(b, stsz.start + 8);
    if (!count || count > MAX_SAMPLES) return null;
    const sizeOf = (i) => (fixed ? fixed : u32(b, stsz.start + 12 + i * 4));

    // Decode times from stts, composition offsets from ctts (versions 0 and 1 both read as signed).
    const dts = new Array(count);
    let n = 0, time = 0;
    const runs = u32(b, stts.start + 4);
    for (let r = 0; r < runs && n < count; r++) {
      const c = u32(b, stts.start + 8 + r * 8), d = u32(b, stts.start + 12 + r * 8);
      for (let k = 0; k < c && n < count; k++) { dts[n++] = time; time += d; }
    }
    if (n !== count) return null;
    const off = new Array(count).fill(0);
    const ctts = one("ctts");
    if (ctts) {
      let i = 0;
      const cr = u32(b, ctts.start + 4);
      for (let r = 0; r < cr && i < count; r++) {
        const c = u32(b, ctts.start + 8 + r * 8), d = u32(b, ctts.start + 12 + r * 8) | 0;
        for (let k = 0; k < c && i < count; k++) off[i++] = d;
      }
    }
    const stss = one("stss");
    const keys = new Set();
    if (stss) { const kc = u32(b, stss.start + 4); for (let i = 0; i < kc; i++) keys.add(u32(b, stss.start + 8 + i * 4) - 1); }

    // Where each sample sits: chunks (stco) filled by runs of samples-per-chunk (stsc).
    const chunks = u32(b, stco.start + 4);
    const chunkAt = (c) => (wide ? u64(b, stco.start + 8 + c * 8) : u32(b, stco.start + 8 + c * 4));
    const sc = u32(b, stsc.start + 4);
    const offset = new Array(count);
    let s = 0;
    for (let r = 0; r < sc && s < count; r++) {
      const first = u32(b, stsc.start + 8 + r * 12) - 1;
      const per = u32(b, stsc.start + 12 + r * 12);
      const last = r + 1 < sc ? u32(b, stsc.start + 8 + (r + 1) * 12) - 1 : chunks;
      for (let c = first; c < last && c < chunks && s < count; c++) {
        let pos = chunkAt(c);
        for (let k = 0; k < per && s < count; k++) { offset[s] = pos; pos += sizeOf(s); s++; }
      }
    }
    if (s !== count) return null;

    const samples = [];
    for (let i = 0; i < count; i++) {
      samples.push({ offset: offset[i], size: sizeOf(i), dts: dts[i] / scale, cts: (dts[i] + off[i]) / scale, key: stss ? keys.has(i) : true });
    }
    if (!samples[0].key) return null;
    const duration = Math.max(...samples.map((x) => x.cts));
    return {
      codec: `avc1.${hex(1)}${hex(2)}${hex(3)}`,
      description: b.slice(avcC.start, avcC.end),
      width, height, duration, samples,
    };
  }

  /**
   * What to decode to show the frame at `time` (seconds): { target, from } as sample indexes in decode order: `from` is
   * the key frame at or before the target, `target` the frame shown then (the last whose composition time is not
   * after `time`; the first frame before the start). null for no samples.
   */
  function planSeek(samples, time) {
    if (!samples?.length) return null;
    let target = 0;
    for (let i = 0; i < samples.length; i++) if (samples[i].cts <= time + 1e-6 && samples[i].cts >= samples[target].cts) target = i;
    let from = target;
    while (from > 0 && !samples[from].key) from--;
    return { target, from };
  }

  /** A small least-recently-used store; `drop(value)` runs on whatever leaves it (closes a frame). */
  function lru(max, drop) {
    const map = new Map();
    return {
      get(k) { if (!map.has(k)) return undefined; const v = map.get(k); map.delete(k); map.set(k, v); return v; },
      set(k, v) {
        if (map.has(k)) { const old = map.get(k); if (old !== v) drop(old); map.delete(k); }
        map.set(k, v);
        while (map.size > max) { const first = map.keys().next().value; drop(map.get(first)); map.delete(first); }
      },
      clear() { for (const v of map.values()) drop(v); map.clear(); },
      get size() { return map.size; },
    };
  }

  /**
   * Opens `bytes` for exact frames. `host` is { VideoDecoder, EncodedVideoChunk } (the page's, or a test's fake).
   * Resolves to { track, frameAt(seconds), close() } or null when this file or browser cannot do it. `frameAt` gives a
   * VideoFrame that stays valid until the next calls evict it (do not close it yourself), or null when a newer request
   * made this one stale. Requests run one at a time; of several waiting only the latest is decoded.
   */
  async function open(bytes, host, cacheSize = 6) {
    const track = parseMp4(bytes);
    if (!track || !host?.VideoDecoder || !host.EncodedVideoChunk) return null;
    const config = { codec: track.codec, codedWidth: track.width, codedHeight: track.height, description: track.description };
    try {
      const sup = await host.VideoDecoder.isConfigSupported(config);
      if (!sup?.supported) return null;
    } catch { return null; }
    const cache = lru(cacheSize, (f) => { try { f.close(); } catch { /* already closed */ } });
    let latest = 0, busy = Promise.resolve(), closed = false;

    async function decodeTo(plan) {
      const out = [];
      const dec = new host.VideoDecoder({ output: (f) => out.push(f), error: () => undefined });
      try {
        dec.configure(config);
        for (let i = plan.from; i <= plan.target; i++) {
          const s = track.samples[i];
          dec.decode(new host.EncodedVideoChunk({ type: s.key ? "key" : "delta", timestamp: Math.round(s.cts * 1e6), data: bytes.subarray(s.offset, s.offset + s.size) }));
        }
        await dec.flush();
      } catch { /* a failed decode leaves what came out so far */ }
      try { dec.close(); } catch { /* closed already */ }
      const want = Math.round(track.samples[plan.target].cts * 1e6);
      let hit = null;
      for (const f of out) { if (!hit && f.timestamp === want) hit = f; else try { f.close(); } catch { /* ignore */ } }
      return hit;
    }

    return {
      track,
      frameAt(seconds) {
        const mine = ++latest;
        const run = async () => {
          if (closed || mine !== latest) return null; // a newer scrub position replaced this one
          const plan = planSeek(track.samples, Math.max(0, seconds));
          if (!plan) return null;
          const cached = cache.get(plan.target);
          if (cached) return cached;
          const frame = await decodeTo(plan);
          if (!frame) return null;
          if (closed) { try { frame.close(); } catch { /* ignore */ } return null; }
          cache.set(plan.target, frame);
          return mine === latest ? frame : null;
        };
        const p = busy.then(run, run);
        busy = p.catch(() => null);
        return p;
      },
      close() { closed = true; cache.clear(); },
    };
  }

  globalThis.KFrames = { parseMp4, planSeek, lru, open };
})();
