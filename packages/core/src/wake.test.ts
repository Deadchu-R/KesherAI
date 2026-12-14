import { test } from "node:test";
import assert from "node:assert/strict";
import { broadcastOf, lanCard, macBytes, magicPacket, ownMac, sendWake } from "./wake.js";

test("wake: the magic packet is six 0xFF and the MAC sixteen times (102 bytes)", () => {
  const packet = magicPacket("aa:bb:cc:dd:ee:ff");
  assert.ok(packet);
  assert.equal(packet.length, 102);
  assert.deepEqual([...packet.subarray(0, 6)], [255, 255, 255, 255, 255, 255]);
  const mac = Buffer.from("aabbccddeeff", "hex");
  for (let k = 0; k < 16; k++) assert.deepEqual([...packet.subarray(6 + 6 * k, 12 + 6 * k)], [...mac], `copy ${k}`);
  // The other spellings devices publish make the same packet.
  assert.deepEqual([...magicPacket("AA-BB-CC-DD-EE-FF")!], [...packet]);
  assert.deepEqual([...magicPacket("aabb.ccdd.eeff")!], [...packet]);
});

test("wake: a string that is not a MAC address has no packet and cannot be sent", async () => {
  assert.equal(magicPacket("not a mac"), undefined);
  assert.equal(magicPacket("aa:bb:cc:dd:ee"), undefined);
  assert.equal(magicPacket(42), undefined);
  assert.equal(macBytes(" aa:bb:cc:dd:ee:ff ")!.length, 6);
  await assert.rejects(sendWake("aa:bb:cc:dd:ee"), /not a MAC address/);
});

test("wake: the broadcast address of a home network, where the packet is sent", () => {
  assert.equal(broadcastOf("192.168.1.20", "255.255.255.0"), "192.168.1.255");
  assert.equal(broadcastOf("10.0.5.9", "255.255.0.0"), "10.0.255.255");
});

test("wake: this computer publishes a MAC in the spelling the packet accepts", () => {
  const mac = ownMac();
  if (mac === undefined) return; // a computer with no LAN card (the test machine has one)
  assert.match(mac, /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/);
  assert.ok(magicPacket(mac));
  assert.match(lanCard()!.broadcast, /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/);
});
