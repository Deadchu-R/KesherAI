import assert from "node:assert/strict";
import { test } from "node:test";
import { buildWatchNextEntry, kodiGetChannels, parseKodiChannels, tvMcpPinOk, tvMediaKeyCode, tvRemoteLabels } from "./tv-control.js";

test("toggle follows the playback state", () => {
  assert.equal(tvMediaKeyCode("toggle", "playing"), 127);
  assert.equal(tvMediaKeyCode("toggle", "paused"), 126);
});

test("kodi channels request and parse", () => {
  assert.equal(kodiGetChannels(1).method, "PVR.GetChannels");
  const ch = parseKodiChannels({ result: { channels: [{ channelid: 3, label: "A", channelnumber: 5, broadcastnow: { title: "X" } }, { bad: 1 }] } });
  assert.deepEqual(ch, [{ id: 3, number: "5", name: "A", now: "X", next: undefined }]);
  assert.deepEqual(parseKodiChannels(null), []);
});

test("mcp pin gate", () => {
  assert.equal(tvMcpPinOk("1234", "1234"), true);
  assert.equal(tvMcpPinOk("1234", "1235"), false);
  assert.equal(tvMcpPinOk("1234", "12345"), false);
  assert.equal(tvMcpPinOk(undefined, ""), false);
});

test("watch next and labels", () => {
  assert.equal(buildWatchNextEntry({ title: "t", positionMs: 99, durationMs: 100, intentUri: "u" }), null);
  assert.equal(buildWatchNextEntry({ title: "t", positionMs: 10, durationMs: 100, intentUri: "u" })?.watchNextType, 0);
  assert.equal(tvRemoteLabels("he").dir, "rtl");
});
