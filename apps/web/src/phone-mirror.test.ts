import { test } from "node:test";
import assert from "node:assert/strict";
import { avcCodec, FRAME_US, isLinuxWebKitGtk, MirrorDecoder, MirrorPacketReader, pickMirrorDecoder, RESET_VIDEO, type DecoderLike, type MirrorPacket } from "./phone-mirror.js";

const SPS = Uint8Array.of(0, 0, 0, 1, 0x67, 0x64, 0x00, 0x2a, 0xac, 0, 0, 0, 1, 0x68, 0xee);
const GTK = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";
const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function header(flags: bigint, len: number): Uint8Array {
  const b = new Uint8Array(12);
  const v = new DataView(b.buffer);
  v.setBigUint64(0, flags);
  v.setUint32(8, len);
  return b;
}

test("packet reader: config, keyframe and pts, split over chunks", () => {
  const r = new MirrorPacketReader();
  const cfg = [...header(1n << 63n, SPS.length), ...SPS];
  const key = [...header((1n << 62n) | 16_667n, 3), 1, 2, 3];
  const all = Uint8Array.from([...cfg, ...key]);
  const first = r.push(all.slice(0, 20));
  assert.equal(first.length, 0);
  const rest = r.push(all.slice(20));
  assert.equal(rest.length, 2);
  assert.equal(rest[0]!.config, true);
  assert.equal(rest[0]!.keyframe, false);
  assert.deepEqual(rest[1], { config: false, keyframe: true, pts: 16_667, data: Uint8Array.of(1, 2, 3) });
});

test("codec string from the SPS", () => {
  assert.equal(avcCodec(SPS), "avc1.64002a");
  assert.equal(avcCodec(Uint8Array.of(0, 0, 1, 0x68, 1, 2, 3, 4)), undefined);
});

test("decoder choice: WebCodecs, Rust FFmpeg on WebKitGTK, none", () => {
  assert.equal(isLinuxWebKitGtk(GTK), true);
  assert.equal(isLinuxWebKitGtk(CHROME), false);
  assert.equal(pickMirrorDecoder({ userAgent: CHROME, hasWebCodecs: true, hasRustDecoder: true }).kind, "webcodecs");
  assert.equal(pickMirrorDecoder({ userAgent: GTK, hasWebCodecs: true, hasRustDecoder: true }).kind, "rust-ffmpeg");
  assert.equal(pickMirrorDecoder({ userAgent: GTK, hasWebCodecs: true, h264Supported: true, hasRustDecoder: true }).kind, "webcodecs");
  assert.equal(pickMirrorDecoder({ userAgent: GTK, hasWebCodecs: false, hasRustDecoder: true }).kind, "rust-ffmpeg");
  assert.equal(pickMirrorDecoder({ userAgent: GTK, hasWebCodecs: false, hasRustDecoder: false }).kind, "none");
});

class FakeDecoder implements DecoderLike {
  state: CodecState = "unconfigured";
  decodeQueueSize = 0;
  chunks: Array<{ type: string; timestamp: number; length: number }> = [];
  readonly error: (e: unknown) => void;
  constructor(error: (e: unknown) => void) {
    this.error = error;
  }
  configure(): void {
    this.state = "configured";
  }
  decode(c: { type: "key" | "delta"; timestamp: number; data: Uint8Array }): void {
    this.chunks.push({ type: c.type, timestamp: c.timestamp, length: c.data.length });
  }
  close(): void {
    this.state = "closed";
  }
}

const cfg: MirrorPacket = { config: true, keyframe: false, pts: 0, data: SPS };
const key = (pts = 0): MirrorPacket => ({ config: false, keyframe: true, pts, data: Uint8Array.of(9) });
const delta = (pts = 0): MirrorPacket => ({ config: false, keyframe: false, pts, data: Uint8Array.of(8) });

test("WebCodecs at 60 fps: config before the keyframe, 16 667 µs steps", () => {
  const made: FakeDecoder[] = [];
  const sent: number[] = [];
  const m = new MirrorDecoder({ kind: "webcodecs", sendControl: (b) => sent.push(b[0]!), makeDecoder: (_o, e) => (made.push(new FakeDecoder(e)), made.at(-1)!) });
  m.push(cfg);
  m.push(key());
  m.push(delta());
  m.push(delta());
  const d = made[0]!;
  assert.deepEqual(d.chunks.map((c) => c.type), ["key", "delta", "delta"]);
  assert.equal(d.chunks[0]!.length, SPS.length + 1);
  assert.deepEqual(d.chunks.map((c) => c.timestamp), [FRAME_US, 2 * FRAME_US, 3 * FRAME_US]);
  assert.deepEqual(sent, []);
});

test("RESET_VIDEO: a decoder error asks the phone, the next keyframe brings the picture back", () => {
  let t = 0;
  const made: FakeDecoder[] = [];
  const sent: number[] = [];
  const m = new MirrorDecoder({ kind: "webcodecs", now: () => t, sendControl: (b) => sent.push(b[0]!), makeDecoder: (_o, e) => (made.push(new FakeDecoder(e)), made.at(-1)!) });
  m.push(cfg);
  m.push(key());
  made[0]!.error(new Error("decode"));
  assert.deepEqual(sent, [RESET_VIDEO]);
  m.push(delta()); // dropped: waits for the keyframe, the reset is not sent again within a second
  assert.equal(sent.length, 1);
  m.push(cfg);
  m.push(key());
  assert.equal(made.length, 2);
  assert.deepEqual(made[1]!.chunks.map((c) => c.type), ["key"]);
  // A backlog also asks for a reset.
  t = 5000;
  made[1]!.decodeQueueSize = 20;
  m.push(delta());
  assert.deepEqual(sent, [RESET_VIDEO, RESET_VIDEO]);
});

test("WebCodecs that keeps failing moves to the Rust FFmpeg decoder", async () => {
  let t = 0;
  const made: FakeDecoder[] = [];
  const soft: Array<{ keyframe: boolean; length: number }> = [];
  const switched: string[] = [];
  const m = new MirrorDecoder({
    kind: "webcodecs",
    now: () => t,
    sendControl: () => undefined,
    makeDecoder: (_o, e) => (made.push(new FakeDecoder(e)), made.at(-1)!),
    soft: { decode: async (data, keyframe) => (soft.push({ keyframe, length: data.length }), { width: 1, height: 1, rgba: new Uint8ClampedArray(4) }), reset: () => undefined },
    onSwitch: (k) => switched.push(k),
  });
  for (let i = 0; i < 3; i++) {
    m.push(cfg);
    m.push(key());
    made.at(-1)!.error(new Error("gpu"));
    t += 2000;
  }
  assert.equal(m.kind, "rust-ffmpeg");
  assert.deepEqual(switched, ["rust-ffmpeg"]);
  m.push(cfg);
  m.push(key());
  m.push(delta());
  await m.idle();
  assert.deepEqual(soft, [{ keyframe: true, length: SPS.length + 1 }, { keyframe: false, length: 1 }]);
  assert.equal(m.painted, 2);
});
