import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error plain browser script, it sets globalThis.KFrames
import "../../../plugins/video-editor/ui/frames.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
const F = (globalThis as any).KFrames;

const be = (n: number, w = 4) => Array.from({ length: w }, (_, i) => Math.floor(n / 2 ** (8 * (w - 1 - i))) & 255);
const box = (type: string, ...parts: number[][]): number[] => {
  const body = parts.flat();
  return [...be(body.length + 8), ...[...type].map((c) => c.charCodeAt(0)), ...body];
};
const full = (type: string, ...parts: number[][]) => box(type, [0, 0, 0, 0], ...parts);

/** A tiny MP4: six 10-byte samples, key frames at 0 and 3, a B-frame order in ctts, one chunk, timescale 1000. */
function makeMp4(): { file: Uint8Array; payload: number[] } {
  const payload = Array.from({ length: 60 }, (_, i) => i);
  const avcC = box("avcC", [1, 0x64, 0x00, 0x1f, 0xff, 0xe1, 0, 0]);
  const avc1 = box("avc1", new Array(24).fill(0), [0x01, 0x40, 0x00, 0xb4], new Array(50).fill(0), avcC);
  const stsd = full("stsd", be(1), avc1);
  const stts = full("stts", be(1), be(6), be(40));
  const ctts = full("ctts", be(6), ...[0, 80, 0, 40, 80, 0].flatMap((d) => [be(1), be(d)]));
  const stss = full("stss", be(2), be(1), be(4));
  const stsz = full("stsz", be(10), be(6));
  const stsc = full("stsc", be(1), be(1), be(6), be(1));
  const buildMoov = (chunkAt: number) => {
    const stco = full("stco", be(1), be(chunkAt));
    const stbl = box("stbl", stsd, stts, ctts, stss, stsz, stsc, stco);
    const mdhd = full("mdhd", be(0), be(0), be(1000), be(240), [0, 0, 0, 0]);
    const hdlr = full("hdlr", be(0), [..."vide"].map((c) => c.charCodeAt(0)), new Array(13).fill(0));
    return box("moov", box("trak", box("mdia", mdhd, hdlr, box("minf", stbl))));
  };
  const ftyp = box("ftyp", [..."isom"].map((c) => c.charCodeAt(0)), be(0));
  const moovLen = buildMoov(0).length;
  const moov = buildMoov(ftyp.length + moovLen + 8);
  return { file: Uint8Array.from([...ftyp, ...moov, ...be(payload.length + 8), ...[..."mdat"].map((c) => c.charCodeAt(0)), ...payload]), payload };
}

test("the sample table of a small MP4 is read: codec, size, times, key frames, places", () => {
  const { file } = makeMp4();
  const t = F.parseMp4(file);
  assert.equal(t.codec, "avc1.64001f");
  assert.deepEqual([t.width, t.height], [320, 180]);
  assert.equal(t.samples.length, 6);
  assert.deepEqual(t.samples.map((s: any) => s.key), [true, false, false, true, false, false]);
  assert.deepEqual(t.samples.map((s: any) => Math.round(s.cts * 1000)), [0, 120, 80, 160, 240, 200]);
  assert.equal(t.samples[2].size, 10);
  assert.equal(t.samples[2].offset - t.samples[1].offset, 10);
  assert.equal(file[t.samples[1].offset], 10, "the second sample starts at byte 10 of the payload");
});

test("what is not readable gives null, never a throw", () => {
  assert.equal(F.parseMp4(new Uint8Array(0)), null);
  assert.equal(F.parseMp4(Uint8Array.from([0, 0, 0, 12, 109, 111, 111, 118, 1, 2, 3, 4, 5, 6, 7, 8, 9])), null);
  const { file } = makeMp4();
  assert.equal(F.parseMp4(file.subarray(0, file.length - 70)), null, "cut short");
});

test("planSeek picks the key frame before the target and the frame shown at that moment", () => {
  const { file } = makeMp4();
  const s = F.parseMp4(file).samples;
  assert.deepEqual(F.planSeek(s, 0), { target: 0, from: 0 });
  assert.deepEqual(F.planSeek(s, 0.09), { target: 2, from: 0 }, "the B-frame at 80 ms, not the one at 120");
  assert.deepEqual(F.planSeek(s, 0.2), { target: 5, from: 3 });
  assert.deepEqual(F.planSeek(s, 99), { target: 4, from: 3 }, "after the end: the last frame");
  assert.equal(F.planSeek([], 1), null);
});

test("the cache drops the least recently used frame and closes it", () => {
  const closed: number[] = [];
  const c = F.lru(2, (v: number) => closed.push(v));
  c.set(1, 10); c.set(2, 20); c.get(1); c.set(3, 30);
  assert.deepEqual(closed, [20]);
  assert.equal(c.size, 2);
  c.clear();
  assert.deepEqual(closed, [20, 10, 30]);
});

/** A decoder that answers every chunk it was given with a frame of the same timestamp when flushed. */
function fakeHost(supported = true) {
  const decoded: string[][] = [];
  class Chunk { constructor(public init: any) {} }
  class Dec {
    static async isConfigSupported() { return { supported }; }
    got: any[] = [];
    constructor(public cb: any) {}
    configure() { /* nothing */ }
    decode(c: any) { this.got.push(c); }
    async flush() { decoded.push(this.got.map((c) => `${c.init.type}@${c.init.timestamp}`)); for (const c of this.got) this.cb.output({ timestamp: c.init.timestamp, closed: false, close() { this.closed = true; } }); }
    close() { /* nothing */ }
  }
  return { host: { VideoDecoder: Dec, EncodedVideoChunk: Chunk }, decoded };
}

test("frameAt decodes from the key frame, returns the exact frame and serves a repeat from the cache", async () => {
  const { host, decoded } = fakeHost();
  const r = await F.open(makeMp4().file, host);
  const f = await r.frameAt(0.2);
  assert.equal(f.timestamp, 200_000);
  assert.deepEqual(decoded[0], ["key@160000", "delta@240000", "delta@200000"]);
  assert.equal((await r.frameAt(0.2)).timestamp, 200_000);
  assert.equal(decoded.length, 1, "no second decode");
  r.close();
  assert.equal(f.closed, true, "closing the reader closes its frames");
});

test("of several quick scrubs only the last is decoded; an older one answers null", async () => {
  const { host, decoded } = fakeHost();
  const r = await F.open(makeMp4().file, host);
  const a = r.frameAt(0.0), b = r.frameAt(0.09), c = r.frameAt(0.2);
  assert.equal(await a, null);
  assert.equal(await b, null);
  assert.equal((await c).timestamp, 200_000);
  assert.equal(decoded.length, 1);
});

test("no WebCodecs, an unsupported config or an unreadable file open to null", async () => {
  assert.equal(await F.open(makeMp4().file, {}), null);
  assert.equal(await F.open(makeMp4().file, fakeHost(false).host), null);
  assert.equal(await F.open(new Uint8Array(40), fakeHost().host), null);
});
