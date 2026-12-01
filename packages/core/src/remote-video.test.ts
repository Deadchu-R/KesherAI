import { test } from "node:test";
import assert from "node:assert/strict";
import { AuSplitter, BITRATE_STEPS, LiveVideo, codecFromSps, stepBitrate, streamArgs, type VideoProc } from "./remote-video.js";
import { liveEncoderArgs } from "./video-encoder.js";

const SC = Buffer.from([0, 0, 0, 1]);
/** One NAL unit with a start code. */
const nal = (type: number, ...body: number[]) => Buffer.concat([SC, Buffer.from([type, ...body])]);
const aud = () => nal(9, 0xf0);
const sps = () => nal(0x67, 0x42, 0xe0, 0x1e, 0xaa);
const idr = () => nal(0x65, 1, 2, 3);
const slice = () => nal(0x41, 4, 5);

test("bitrate: down at once when the link slows, up one step only after three good samples", () => {
  let s = { level: 3, up: 0 };
  s = stepBitrate(s, 300);
  assert.equal(s.level, 0);
  s = stepBitrate(s, 30);
  s = stepBitrate(s, 30);
  assert.equal(s.level, 0, "two good samples are not enough");
  s = stepBitrate(s, 30);
  assert.equal(s.level, 1);
  assert.equal(stepBitrate({ level: 2, up: 0 }, 100).level, 2);
  assert.equal(BITRATE_STEPS[stepBitrate({ level: 3, up: 0 }, 200).level], 1500);
});

test("stream arguments: image pipe in, low-delay H.264 with delimiters out; each encoder gets its own options", () => {
  const a = streamArgs("libx264", "image/jpeg", 3000);
  assert.deepEqual(a.slice(a.indexOf("-f"), a.indexOf("-f") + 4), ["-f", "image2pipe", "-c:v", "mjpeg"]);
  assert.ok(a.join(" ").includes("-tune zerolatency") && a.join(" ").includes("-b:v 3000k") && a.join(" ").includes("aud=insert") && a.at(-1) === "-");
  assert.ok(streamArgs("h264_nvenc", "image/png", 2000).join(" ").includes("-c:v png"));
  assert.ok(liveEncoderArgs("h264_nvenc", 2000).codec.includes("ll"));
  assert.ok(liveEncoderArgs("h264_amf", 2000).codec.includes("ultralowlatency"));
  assert.deepEqual(liveEncoderArgs("h264_vaapi", 2000).input.length, 2);
  assert.ok(liveEncoderArgs("libx264", 100).codec.includes("200k"), "a floor of 200 kbps");
});

test("codec string from the SPS", () => {
  assert.equal(codecFromSps(Buffer.from([0x67, 0x42, 0xe0, 0x1e])), "avc1.42e01e");
  assert.equal(codecFromSps(Buffer.from([0x65, 1, 2, 3])), undefined);
});

test("the splitter cuts frames at delimiters, flags keyframes and finds the codec; a frame waits for its end", () => {
  const sp = new AuSplitter();
  const key = Buffer.concat([aud(), sps(), nal(0x68, 1), idr()]);
  const delta = Buffer.concat([aud(), slice()]);
  // Bytes arrive in odd pieces.
  const all = Buffer.concat([key, delta, aud()]);
  const out = [...sp.push(all.subarray(0, 7)), ...sp.push(all.subarray(7, 20)), ...sp.push(all.subarray(20))];
  assert.equal(out.length, 2);
  assert.deepEqual([out[0]!.key, out[0]!.codec], [true, "avc1.42e01e"]);
  assert.deepEqual([out[1]!.key, out[1]!.codec], [false, undefined]);
  assert.deepEqual(out[0]!.data, key);
  assert.equal(sp.flush().length, 0, "a lone delimiter is not a picture");
  const sp2 = new AuSplitter();
  sp2.push(Buffer.concat([aud(), slice()]));
  const f = sp2.flush();
  assert.equal(f.length, 1, "a finished frame is released when the encoder goes quiet");
  assert.equal(sp2.flush().length, 0);
});

/** A fake encoder process: it answers each picture with one frame. */
function fakeProc(onStart: () => void) {
  let data: (c: Buffer) => void = () => undefined;
  let exit: () => void = () => undefined;
  let killed = false;
  const written: Buffer[] = [];
  const proc: VideoProc = {
    write: (b) => (written.push(b), true),
    onData: (fn) => (data = fn),
    onExit: (fn) => (exit = fn),
    kill: () => ((killed = true), exit()),
  };
  onStart();
  return { proc, written, emit: (b: Buffer) => data(b), die: () => exit(), killed: () => killed };
}

test("LiveVideo: pictures in, frames out with their own meta; a new size or a keyframe request restarts the process; too many in flight are dropped", async () => {
  const procs: Array<ReturnType<typeof fakeProc>> = [];
  const got: Array<[string, boolean]> = [];
  const lv = new LiveVideo<string>({
    start: () => {
      const p = fakeProc(() => undefined);
      procs.push(p);
      return p.proc;
    },
    onFrame: (au, m) => got.push([m, au.key]),
    onFail: () => assert.fail("must not fail"),
  });
  assert.equal(lv.feed(Buffer.from("a"), "image/jpeg", 100, 50, "A"), true);
  procs[0]!.emit(Buffer.concat([aud(), sps(), idr(), aud()]));
  assert.deepEqual(got, [["A", true]]);
  lv.feed(Buffer.from("b"), "image/jpeg", 100, 50, "B");
  procs[0]!.emit(Buffer.concat([slice(), aud()]));
  assert.deepEqual(got.at(-1), ["B", false]);
  assert.equal(procs.length, 1);
  lv.feed(Buffer.from("c"), "image/jpeg", 200, 50, "C");
  assert.equal(procs.length, 2, "another size starts a new process");
  assert.ok(procs[0]!.killed());
  lv.keyframe();
  lv.feed(Buffer.from("d"), "image/jpeg", 200, 50, "D");
  assert.equal(procs.length, 3, "a keyframe request restarts it");
  lv.setBitrate(1500);
  lv.feed(Buffer.from("e"), "image/jpeg", 200, 50, "E");
  assert.equal(procs.length, 4, "a bitrate change restarts it");
  const ok = [1, 2, 3, 4, 5].map((i) => lv.feed(Buffer.from("x"), "image/jpeg", 200, 50, `m${i}`));
  assert.ok(ok.includes(false), "too many pictures in flight are dropped");
  lv.close();
});

test("LiveVideo: a process that ends without a frame fails the stream (the caller uses JPEG)", () => {
  let failed = 0;
  let p!: ReturnType<typeof fakeProc>;
  const lv = new LiveVideo<string>({ start: () => ((p = fakeProc(() => undefined)), p.proc), onFrame: () => undefined, onFail: () => failed++ });
  lv.feed(Buffer.from("a"), "image/png", 10, 10, "A");
  p.die();
  assert.equal(failed, 1);
  assert.equal(lv.feed(Buffer.from("b"), "image/png", 10, 10, "B"), false);
});
