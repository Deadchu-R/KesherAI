import assert from "node:assert/strict";
import { test } from "node:test";
import { androidAscii, androidInput, AndroidRecordings, type AndroidDevice } from "./android-control.js";
import { sendAndroidText } from "./android-text.js";

test("controls accept fixed navigation keys and integer touch coordinates", () => {
  assert.deepEqual(androidInput({ kind: "key", key: "APP_SWITCH" }), ["input", "keyevent", "KEYCODE_APP_SWITCH"]);
  assert.deepEqual(androidInput({ kind: "tap", x: 0, y: 45 }), ["input", "tap", "0", "45"]);
  assert.deepEqual(androidInput({ kind: "swipe", x: 100, y: 400, toX: 100, toY: 90, ms: 180 }),
    ["input", "swipe", "100", "400", "100", "90", "180"]);
  assert.throws(() => androidInput({ kind: "key", key: "HOME; reboot" }));
  assert.throws(() => androidInput({ kind: "tap", x: "0; reboot", y: 45 }));
});

test("ASCII is shell-quoted and lossless Unicode sharing preserves trailing newlines", async () => {
  assert.deepEqual(androidAscii("it's $5"), ["input", "text", "'it'\\''s%s$5'"]);
  assert.equal(androidAscii("literal %s"), undefined);
  assert.equal(androidAscii("שלום"), undefined);
  const calls: string[][] = [];
  const device: AndroidDevice = { bin: "adb", serial: "test", run: async (args) => { calls.push(args); return Buffer.alloc(0); } };
  assert.deepEqual(await sendAndroidText(device, "hello world", "auto"), { mode: "keyboard" });
  const unicode = "שלום 🐈\n";
  assert.deepEqual(await sendAndroidText(device, unicode, "share"), { mode: "share" });
  assert.equal(calls[0]?.[1], "input");
  assert.ok(calls[1]?.[1]?.includes(Buffer.from(unicode).toString("base64")));
  assert.ok(calls[1]?.[1]?.includes('"${text%.}"'));
  await assert.rejects(sendAndroidText(device, "bad\0text", "share"));
});

test("stopping a recording waits for finalization before making the MP4 available", async () => {
  const completed = Promise.withResolvers<Buffer>();
  const calls: string[][] = [];
  const device: AndroidDevice = { bin: "adb", serial: "test", run: async (args) => {
    calls.push(args);
    if (args[1]?.includes("exec screenrecord")) return completed.promise;
    assert.match(args[1] ?? "", /kill -INT "\$pid"/);
    completed.resolve(Buffer.alloc(0));
    return Buffer.alloc(0);
  } };
  const recordings = new AndroidRecordings();
  assert.deepEqual(await recordings.start(device), { state: "recording", error: undefined });
  await assert.rejects(recordings.start(device));
  assert.throws(() => recordings.source(device.serial));
  assert.equal((await recordings.stop(device.serial)).state, "ready");
  assert.match(recordings.source(device.serial).path, /\.mp4$/);
  assert.equal(calls.length, 2);
});
