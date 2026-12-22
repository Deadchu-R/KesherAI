import { test } from "node:test";
import assert from "node:assert/strict";
import { Duplex } from "node:stream";
import {
  Action,
  CODEC_H264,
  CODEC_OPUS,
  ControlType,
  DEVICE_JAR_PATH,
  ScrcpySession,
  parseDeviceMessage,
  parsePacketHeader,
  serializeKey,
  serializeScroll,
  serializeSetClipboard,
  serializeText,
  serializeTouch,
  serializeUhidCreate,
  serializeUhidDestroy,
  serializeUhidInput,
  serverArgs,
  toU16FixedPoint,
  utf8Truncate,
  type MediaPacket,
  type ScrcpyDeps,
} from "./scrcpy-session.js";

const POS = { x: 100, y: 200, width: 1080, height: 2400 };

test("touch event is 32 big-endian bytes", () => {
  const b = serializeTouch({ action: Action.DOWN, pointerId: -1n, position: POS, pressure: 1, buttons: 1 });
  assert.equal(b.length, 32);
  assert.equal(b[0], ControlType.INJECT_TOUCH_EVENT);
  assert.equal(b[1], Action.DOWN);
  assert.equal(b.readBigInt64BE(2), -1n);
  assert.equal(b.readInt32BE(10), 100);
  assert.equal(b.readInt32BE(14), 200);
  assert.equal(b.readUInt16BE(18), 1080);
  assert.equal(b.readUInt16BE(20), 2400);
  assert.equal(b.readUInt16BE(22), 0xffff);
  assert.equal(b.readUInt32BE(28), 1);
});

test("key event is 14 bytes", () => {
  const b = serializeKey({ action: Action.UP, keycode: 66, repeat: 2, metaState: 0x1000 });
  assert.deepEqual([...b], [0, 1, 0, 0, 0, 66, 0, 0, 0, 2, 0, 0, 0x10, 0]);
});

test("text is length-prefixed and cut to 300 bytes on a character boundary", () => {
  assert.deepEqual([...serializeText("hi")], [1, 0, 0, 0, 2, 0x68, 0x69]);
  const long = serializeText("א".repeat(200)); // 2 bytes each
  assert.equal(long.readUInt32BE(1), 300);
  assert.equal(utf8Truncate("aא", 2).toString("utf8"), "a");
});

test("scroll event is 21 bytes with fixed-point scroll", () => {
  const b = serializeScroll({ position: POS, hScroll: 0, vScroll: -16 });
  assert.equal(b.length, 21);
  assert.equal(b[0], ControlType.INJECT_SCROLL_EVENT);
  assert.equal(b.readInt16BE(13), 0);
  assert.equal(b.readInt16BE(15), -0x8000);
  assert.equal(toU16FixedPoint(0.5), 0x8000);
});

test("set clipboard carries sequence, paste flag and text", () => {
  const b = serializeSetClipboard("שלום", 7n, true);
  assert.equal(b[0], ControlType.SET_CLIPBOARD);
  assert.equal(b.readBigUInt64BE(1), 7n);
  assert.equal(b[9], 1);
  assert.equal(b.readUInt32BE(10), 8);
  assert.equal(b.toString("utf8", 14), "שלום");
});

test("UHID create, input and destroy", () => {
  const c = serializeUhidCreate({ id: 1, vendorId: 0x1234, productId: 0x5678, name: "kb", reportDescriptor: new Uint8Array([5, 1, 9]) });
  assert.deepEqual([...c], [12, 0, 1, 0x12, 0x34, 0x56, 0x78, 2, 0x6b, 0x62, 0, 3, 5, 1, 9]);
  assert.deepEqual([...serializeUhidInput(1, new Uint8Array([0, 0, 4]))], [13, 0, 1, 0, 3, 0, 0, 4]);
  assert.deepEqual([...serializeUhidDestroy(2)], [14, 0, 2]);
});

test("device messages parse, and partial ones wait for more bytes", () => {
  const clip = Buffer.from([0, 0, 0, 0, 3, 0x61, 0x62, 0x63]);
  assert.deepEqual(parseDeviceMessage(clip), { message: { type: "clipboard", text: "abc" }, used: 8 });
  assert.equal(parseDeviceMessage(clip.subarray(0, 6)), undefined);
  const ack = Buffer.alloc(9);
  ack[0] = 1;
  ack.writeBigUInt64BE(5n, 1);
  assert.deepEqual(parseDeviceMessage(ack), { message: { type: "ackClipboard", sequence: 5n }, used: 9 });
  const out = parseDeviceMessage(Buffer.from([2, 0, 1, 0, 2, 9, 8]));
  assert.deepEqual(out?.message, { type: "uhidOutput", id: 1, data: Buffer.from([9, 8]) });
  assert.throws(() => parseDeviceMessage(Buffer.from([99])));
});

test("packet header flags", () => {
  const h = Buffer.alloc(12);
  h.writeBigUInt64BE((1n << 62n) | 1234n, 0);
  h.writeUInt32BE(10, 8);
  assert.deepEqual(parsePacketHeader(h), { config: false, keyFrame: true, pts: 1234n, size: 10 });
  h.writeBigUInt64BE(1n << 63n, 0);
  assert.equal(parsePacketHeader(h).config, true);
  assert.equal(parsePacketHeader(h).pts, undefined);
});

test("server args ask for v5.1, h264, opus and a forward tunnel", () => {
  const a = serverArgs(0xabc);
  assert.ok(a.includes(`CLASSPATH=${DEVICE_JAR_PATH}`));
  assert.ok(a.includes("5.1"));
  assert.ok(a.includes("scid=00000abc"));
  assert.ok(a.includes("video_codec=h264"));
  assert.ok(a.includes("audio_codec=opus"));
  assert.ok(a.includes("tunnel_forward=true"));
});

function fakeSocket(): { socket: Duplex; written: Buffer[] } {
  const written: Buffer[] = [];
  const socket = new Duplex({
    read() {},
    write(chunk: Buffer, _enc, cb) {
      written.push(chunk);
      cb();
    },
  });
  return { socket, written };
}

function header(flags: bigint, size: number): Buffer {
  const h = Buffer.alloc(12);
  h.writeBigUInt64BE(flags, 0);
  h.writeUInt32BE(size, 8);
  return h;
}

function fakeDeps(pushOk = true) {
  const calls: string[][] = [];
  let killed = false;
  const video = fakeSocket();
  const audio = fakeSocket();
  const control = fakeSocket();
  const queue = [video, audio, control];
  const deps: ScrcpyDeps = {
    adb: async (args) => {
      calls.push(args);
      return { code: args[0] === "push" && !pushOk ? 1 : 0, out: "" };
    },
    startServer: (args) => {
      calls.push(["server", ...args]);
      return { kill: () => { killed = true; }, on: () => undefined };
    },
    connect: async () => {
      const next = queue.shift();
      if (!next) throw new Error("no more sockets");
      return next.socket;
    },
    sleep: async () => undefined,
  };
  return { deps, calls, video, audio, control, wasKilled: () => killed };
}

test("session pushes, streams, sends controls and cleans up", async () => {
  const f = fakeDeps();
  const name = Buffer.alloc(64);
  name.write("Pixel 9");
  const vmeta = Buffer.alloc(12);
  vmeta.writeUInt32BE(CODEC_H264, 0);
  vmeta.writeUInt32BE(1080, 4);
  vmeta.writeUInt32BE(2400, 8);
  const ameta = Buffer.alloc(4);
  ameta.writeUInt32BE(CODEC_OPUS, 0);
  f.video.socket.push(Buffer.concat([Buffer.from([0]), name, vmeta]));
  f.audio.socket.push(ameta);

  const s = new ScrcpySession(f.deps, { serverJar: "scrcpy-server-v5.1", port: 27183, scid: 0x1234 });
  const info = await s.start();
  assert.deepEqual(info, {
    deviceName: "Pixel 9",
    video: { codec: "h264", width: 1080, height: 2400 },
    audio: { codec: "opus" },
  });
  assert.deepEqual(f.calls[0], ["push", "scrcpy-server-v5.1", DEVICE_JAR_PATH]);
  assert.deepEqual(f.calls[1], ["forward", "tcp:27183", "localabstract:scrcpy_00001234"]);
  assert.equal(f.calls[2]?.[0], "server");

  const videoPackets: MediaPacket[] = [];
  const audioPackets: MediaPacket[] = [];
  s.on("video", (p: MediaPacket) => videoPackets.push(p));
  s.on("audio", (p: MediaPacket) => audioPackets.push(p));
  const clips: string[] = [];
  s.on("clipboard", (t: string) => clips.push(t));

  f.video.socket.push(Buffer.concat([header(1n << 63n, 2), Buffer.from([0, 1])]));
  f.video.socket.push(Buffer.concat([header((1n << 62n) | 33n, 3), Buffer.from([7, 8, 9])]));
  f.audio.socket.push(Buffer.concat([header(20n, 1), Buffer.from([5])]));
  f.control.socket.push(Buffer.from([0, 0, 0, 0, 2, 0x6f]));
  f.control.socket.push(Buffer.from([0x6b]));
  await new Promise((r) => setImmediate(r));

  assert.equal(videoPackets.length, 2);
  assert.equal(videoPackets[0]?.config, true);
  assert.equal(videoPackets[1]?.keyFrame, true);
  assert.equal(videoPackets[1]?.pts, 33n);
  assert.deepEqual([...(videoPackets[1]?.data ?? [])], [7, 8, 9]);
  assert.equal(audioPackets.length, 1);
  assert.deepEqual(clips, ["ok"]);

  s.tap(POS);
  s.pressKey(4);
  assert.equal(s.setClipboard("x"), 1n);
  s.uhidInput(1, new Uint8Array([1]));
  const types = f.control.written.map((b) => b[0]);
  assert.deepEqual(types, [2, 2, 0, 0, 9, 13]);

  let closed = false;
  s.on("close", () => { closed = true; });
  await s.stop();
  assert.equal(closed, true);
  assert.equal(f.wasKilled(), true);
  assert.deepEqual(f.calls.at(-2), ["forward", "--remove", "tcp:27183"]);
  assert.deepEqual(f.calls.at(-1), ["shell", "rm", "-f", DEVICE_JAR_PATH]);
  assert.throws(() => s.tap(POS));
  await s.stop(); // twice is safe
});

test("a failed push throws and deletes any partial JAR", async () => {
  const f = fakeDeps(false);
  const s = new ScrcpySession(f.deps, { serverJar: "jar", port: 27183 });
  await assert.rejects(s.start(), /adb push/);
  assert.deepEqual(f.calls, [["push", "jar", DEVICE_JAR_PATH], ["shell", "rm", "-f", DEVICE_JAR_PATH]]);
});

test("server that never answers: tunnel and JAR are removed", async () => {
  const f = fakeDeps();
  const deps: ScrcpyDeps = { ...f.deps, connect: async () => { throw new Error("refused"); } };
  const s = new ScrcpySession(deps, { serverJar: "jar", port: 27183, connectTries: 3 });
  await assert.rejects(s.start(), /did not answer/);
  assert.equal(f.wasKilled(), true);
  assert.deepEqual(f.calls.at(-2), ["forward", "--remove", "tcp:27183"]);
  assert.deepEqual(f.calls.at(-1), ["shell", "rm", "-f", DEVICE_JAR_PATH]);
});
