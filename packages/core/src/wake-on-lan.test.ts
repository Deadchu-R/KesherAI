import assert from "node:assert/strict";
import test from "node:test";
import { magicPacket, wakeDestinations } from "./wake-on-lan.js";

test("magic packet contains six FF bytes and sixteen copies of the MAC", () => {
  const packet = magicPacket("02:ab:12:34:56:78");
  assert.equal(packet.length, 102);
  assert.equal(packet.toString("hex"), "ff".repeat(6) + "02ab12345678".repeat(16));
  assert.throws(() => magicPacket("02:ab:12:34:56"), /Invalid MAC address/);
});

test("wake destinations use only matching LAN adapters and the sender's actual subnet mask", () => {
  const mac = "02:ab:12:34:56:78";
  const local = [
    { address: "192.168.2.10", netmask: "255.255.254.0" },
    { address: "100.64.0.10", netmask: "255.255.255.0" },
  ];
  const adapters = [
    { address: "192.168.3.20", mac },
    { address: "192.168.4.20", mac },
    { address: "192.168.3.255", mac },
    { address: "192.168.3.42", mac: "00:00:00:00:00:00" },
    { address: "100.64.0.20", mac },
  ];
  assert.deepEqual(wakeDestinations(adapters, local), [
    { mac, source: "192.168.2.10", broadcast: "192.168.3.255" },
  ]);
  assert.deepEqual(wakeDestinations(undefined, local), []);
});

test("wake destinations keep to private broadcast addresses", () => {
  const mac = "02:ab:12:34:56:78";
  assert.deepEqual(wakeDestinations([{ address: "192.168.2.20", mac }], [{ address: "192.168.2.10", netmask: "255.0.0.0" }]), []);
});
