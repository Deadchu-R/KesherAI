import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildMagicPacket } from "./wake-on-lan.js";

describe("buildMagicPacket", () => {
  it("builds a 102-byte packet with 6 FF header and 16 MAC repeats", () => {
    const mac = "AA:BB:CC:DD:EE:FF";
    const pkt = buildMagicPacket(mac);
    assert.equal(pkt.length, 102);
    for (let i = 0; i < 6; i++) assert.equal(pkt[i], 0xff, `header byte ${i}`);
    const expected = Buffer.from("aabbccddeeff", "hex");
    for (let r = 0; r < 16; r++) {
      const offset = 6 + r * 6;
      for (let b = 0; b < 6; b++) {
        assert.equal(pkt[offset + b], expected[b], `repeat ${r} byte ${b}`);
      }
    }
  });

  it("accepts dash-separated and bare MACs, case-insensitive", () => {
    const colon = buildMagicPacket("aa:bb:cc:dd:ee:ff");
    const dash = buildMagicPacket("AA-BB-CC-DD-EE-FF");
    const bare = buildMagicPacket("aAbBcCdDeEfF");
    assert.deepEqual(colon, dash);
    assert.deepEqual(colon, bare);
  });

  it("rejects an invalid MAC", () => {
    assert.throws(() => buildMagicPacket("not-a-mac"), /Invalid MAC/);
    assert.throws(() => buildMagicPacket("AA:BB:CC:DD:EE"), /Invalid MAC/);
    assert.throws(() => buildMagicPacket("AA:BB:CC:DD:EE:FF:GG"), /Invalid MAC/);
  });
});
