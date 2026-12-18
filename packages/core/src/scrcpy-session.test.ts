import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { createServer, connect, type Socket } from "node:net";
import type { ChildProcess } from "node:child_process";
import {
  CodecId,
  ControlType,
  SCRCPY_DEVICE_PATH,
  ScrcpySession,
  TouchAction,
  POINTER_ID_GENERIC_FINGER,
  encodeKeycode,
  encodeScroll,
  encodeSetClipboard,
  encodeText,
  encodeTouch,
  encodeUhidCreate,
  encodeUhidDestroy,
  encodeUhidInput,
  parseDeviceMessage,
  parseMediaPacket,
  serverArgs,
  utf8Truncate,
} from "./scrcpy-session.js";

const pos = { x: 100, y: 200, screenWidth: 1080, screenHeight: 2400 };

test("touch message is 32 bytes in scrcpy layout", () => {
  const b = encodeTouch(TouchAction.DOWN, POINTER_ID_GENERIC_FINGER, pos, 1);
  assert.equal(b.length, 32);
  assert.equal(b[0], ControlType.INJECT_TOUCH_EVENT);
  assert.equal(b[1], TouchAction.DOWN);
  assert.equal(b.readBigInt64BE(2), -2n);
  assert.equal(b.readInt32BE(10), 100);
  assert.equal(b.readInt32BE(14), 200);
  assert.equal(b.readUInt16BE(18), 1080);
  assert.equal(b.readUInt16BE(20), 2400);
  assert.equal(b.readUInt16BE(22), 0xffff);
  assert.equal(encodeTouch(TouchAction.UP, 0n, pos, 0.5).readUInt16BE(22), 0x8000);
});

test("key, text and scroll messages", () => {
  const k = encodeKeycode(1, 66, 2, 1);
  assert.deepEqual([...k], [0, 1, 0, 0, 0, 66, 0, 0, 0, 2, 0, 0, 0, 1]);
  const t = encodeText("שלום");
  assert.equal(t[0], ControlType.INJECT_TEXT);
  assert.equal(t.readUInt32BE(1), 8);
  assert.equal(t.toString("utf8", 5), "שלום");
  assert.equal(encodeText("x".repeat(400)).length, 5 + 300);
  const s = encodeScroll(pos, 0, -16);
  assert.equal(s.length, 21);
  assert.equal(s.readInt16BE(13), 0);
  assert.equal(s.readInt16BE(15), -0x8000);
  assert.equal(encodeScroll(pos, 99, 0).readInt16BE(13), 0x7fff);
});

test("utf8Truncate never splits a character", () => {
  assert.equal(utf8Truncate("אב", 3).toString("utf8"), "א");
  assert.equal(utf8Truncate("abc", 10).length, 3);
});

test("clipboard and UHID messages", () => {
  const c = encodeSetClipboard(7n, "hi", true);
  assert.deepEqual([...c], [9, 0, 0, 0, 0, 0, 0, 0, 7, 1, 0, 0, 0, 2, 0x68, 0x69]);
  const u = encodeUhidCreate(2, 0x1234, 0x5678, "kb", Uint8Array.from([5, 1]));
  assert.deepEqual([...u], [12, 0, 2, 0x12, 0x34, 0x56, 0x78, 2, 0x6b, 0x62, 0, 2, 5, 1]);
  assert.deepEqual([...encodeUhidInput(2, Uint8Array.from([9, 8, 7]))], [13, 0, 2, 0, 3, 9, 8, 7]);
  assert.deepEqual([...encodeUhidDestroy(2)], [14, 0, 2]);
});

test("device messages parse, also when split", () => {
  const clip = Buffer.concat([Buffer.from([0, 0, 0, 0, 3]), Buffer.from("abc")]);
  assert.equal(parseDeviceMessage(clip.subarray(0, 6)), undefined);
  assert.deepEqual(parseDeviceMessage(clip), { msg: { type: "clipboard", text: "abc" }, size: 8 });
  const ack = Buffer.from([1, 0, 0, 0, 0, 0, 0, 0, 7]);
  assert.deepEqual(parseDeviceMessage(ack)?.msg, { type: "ackClipboard", sequence: 7n });
  const out = parseDeviceMessage(Buffer.from([2, 0, 2, 0, 1, 0x42]));
  assert.deepEqual(out?.msg, { type: "uhidOutput", id: 2, data: Buffer.from([0x42]) });
  assert.throws(() => parseDeviceMessage(Buffer.from([99])));
});

test("media packet header: config, key frame and pts", () => {
  const head = Buffer.alloc(12);
  head.writeBigUInt64BE((1n << 62n) | 1234n, 0);
  head.writeUInt32BE(2, 8);
  const p = parseMediaPacket(Buffer.concat([head, Buffer.from([1, 2])]));
  assert.deepEqual(p?.packet, { config: false, keyFrame: true, ptsUs: 1234n, data: Buffer.from([1, 2]) });
  head.writeBigUInt64BE(1n << 63n, 0);
  assert.equal(parseMediaPacket(Buffer.concat([head, Buffer.from([1, 2])]))?.packet.config, true);
  assert.equal(parseMediaPacket(head), undefined);
});

test("server args ask for v5.1, H.264 and Opus over a forward tunnel", () => {
  const a = serverArgs(0xab, { audio: true, control: true, maxSize: 1024 });
  assert.equal(a[0], `CLASSPATH=${SCRCPY_DEVICE_PATH}`);
  assert.ok(a.includes("5.1"));
  assert.ok(a.includes("scid=000000ab"));
  assert.ok(a.includes("video_codec=h264"));
  assert.ok(a.includes("audio_codec=opus"));
  assert.ok(a.includes("tunnel_forward=true"));
  assert.ok(a.includes("max_size=1024"));
  assert.ok(!serverArgs(1, { audio: false, control: false }).includes("audio_codec=opus"));
});

function packet(flags: bigint, data: number[]): Buffer {
  const h = Buffer.alloc(12);
  h.writeBigUInt64BE(flags, 0);
  h.writeUInt32BE(data.length, 8);
  return Buffer.concat([h, Buffer.from(data)]);
}

test("session pushes, streams, sends controls and cleans up", async () => {
  // A fake phone: a TCP server that answers the three connections like scrcpy-server.
  const accepted: Socket[] = [];
  const controlBytes: Buffer[] = [];
  const phone = createServer((s) => {
    accepted.push(s);
    if (accepted.length === 1) {
      const name = Buffer.alloc(64);
      name.write("Pixel");
      const meta = Buffer.alloc(12);
      meta.writeUInt32BE(CodecId.H264, 0);
      meta.writeUInt32BE(1080, 4);
      meta.writeUInt32BE(2400, 8);
      s.write(Buffer.concat([Buffer.from([0]), name, meta, packet(1n << 63n, [0, 0, 1]), packet((1n << 62n) | 5n, [7])]));
    } else if (accepted.length === 2) {
      const codec = Buffer.alloc(4);
      codec.writeUInt32BE(CodecId.OPUS, 0);
      s.write(Buffer.concat([codec, packet(9n, [3, 4])]));
    } else {
      s.on("data", (d: Buffer) => controlBytes.push(d));
      s.write(Buffer.from([0, 0, 0, 0, 2, 0x6f, 0x6b]));
    }
  });
  await new Promise<void>((r) => phone.listen(0, "127.0.0.1", r));
  const port = (phone.address() as { port: number }).port;

  const adbCalls: string[][] = [];
  const server = new EventEmitter() as ChildProcess;
  let killed = false;
  Object.assign(server, { exitCode: null, killed: false, kill: () => ((killed = true), true) });

  const video: boolean[] = [];
  const audio: number[][] = [];
  let meta: { deviceName: string; width: number } | undefined;
  let clip = "";
  let closed = "";
  const session = new ScrcpySession(
    {
      serverJar: "scrcpy-server-v5.1",
      serial: "ABC",
      port: 1,
      adb: async (args) => (adbCalls.push(args), { code: 0, out: "" }),
      startServer: () => server,
      connectSocket: () =>
        new Promise((res, rej) => {
          const s = connect({ host: "127.0.0.1", port }, () => res(s));
          s.once("error", rej);
        }),
    },
    {
      onVideoMeta: (m) => (meta = m),
      onVideo: (p) => video.push(p.config),
      onAudio: (p) => audio.push([...p.data]),
      onDeviceMessage: (m) => (clip = m.type === "clipboard" ? m.text : clip),
      onClose: (r) => (closed = r),
    },
  );
  await session.start();
  await new Promise((r) => setTimeout(r, 200));

  assert.deepEqual(adbCalls[0], ["-s", "ABC", "push", "scrcpy-server-v5.1", SCRCPY_DEVICE_PATH]);
  assert.deepEqual(adbCalls[1], ["-s", "ABC", "forward", "tcp:1", `localabstract:${session.socketName}`]);
  assert.equal(meta?.deviceName, "Pixel");
  assert.equal(meta?.width, 1080);
  assert.deepEqual(video, [true, false]);
  assert.deepEqual(audio, [[3, 4]]);
  assert.equal(clip, "ok");

  assert.ok(session.tap(pos));
  assert.ok(session.send(encodeSetClipboard(1n, "x")));
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(Buffer.concat(controlBytes).length, 32 + 32 + 15);

  await session.stop();
  assert.ok(killed);
  assert.equal(closed, "stopped");
  assert.deepEqual(adbCalls.slice(-2), [
    ["-s", "ABC", "forward", "--remove", "tcp:1"],
    ["-s", "ABC", "shell", "rm", "-f", SCRCPY_DEVICE_PATH],
  ]);
  assert.equal(session.send(encodeSetClipboard(2n, "y")), false);
  for (const s of accepted) s.destroy();
  await new Promise((r) => phone.close(() => r(undefined)));
});

test("a failed push cleans up and throws", async () => {
  const calls: string[][] = [];
  const s = new ScrcpySession({
    serverJar: "missing.jar",
    adb: async (args) => (calls.push(args), { code: 1, out: "no file" }),
  });
  await assert.rejects(s.start(), /adb push failed/);
  assert.equal(calls.length, 1);
  assert.ok(s.isStopped);
});
