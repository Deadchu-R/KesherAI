import { test } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { magicPacketBytes, sendMagicPacket } from "./wake-on-lan.js";

const MAC = "aa:bb:cc:dd:ee:ff";
const MAC_BYTES = [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff];

test("magicPacketBytes: 6 × 0xFF then the MAC 16 times — 102 bytes", () => {
  const packet = magicPacketBytes(MAC);
  assert.equal(packet.length, 102);
  assert.deepEqual([...packet.subarray(0, 6)], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  for (let i = 0; i < 16; i++) assert.deepEqual([...packet.subarray(6 + i * 6, 12 + i * 6)], MAC_BYTES, `repeat ${i + 1}`);
});

test("magicPacketBytes: the other MAC spellings are the same packet; nonsense and the all-zero MAC are refused", () => {
  assert.deepEqual(magicPacketBytes("AA-BB-CC-DD-EE-FF"), magicPacketBytes(MAC));
  assert.deepEqual(magicPacketBytes("aabbccddeeff"), magicPacketBytes(MAC));
  assert.throws(() => magicPacketBytes("nope"), /Not a MAC address/);
  assert.throws(() => magicPacketBytes("aa:bb:cc:dd:ee"), /Not a MAC address/);
  assert.throws(() => magicPacketBytes("00:00:00:00:00:00"), /Not a MAC address/);
});

test("sendMagicPacket: exactly those bytes reach the address it was given", async () => {
  const listener = createSocket("udp4");
  try {
    const got = await new Promise<Buffer>((resolve, reject) => {
      listener.once("error", reject);
      listener.bind(0, "127.0.0.1", () => {
        listener.once("message", (msg) => resolve(msg));
        void sendMagicPacket(MAC, "127.0.0.1", listener.address().port).catch(reject);
      });
    });
    assert.deepEqual(got, magicPacketBytes(MAC));
  } finally {
    listener.close();
  }
});
