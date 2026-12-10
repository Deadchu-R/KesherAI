import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildMagicPacket, WOL_PORT } from "./devices.ts";

describe("Wake-on-LAN magic packet", () => {
  it("builds a 102-byte packet with 6 x 0xFF followed by the MAC repeated 16 times", () => {
    const mac = "AA:BB:CC:DD:EE:FF";
    const packet = buildMagicPacket(mac);
    assert.ok(packet, "valid MAC returns a buffer");
    assert.equal(packet.length, 102, "magic packet is always 102 bytes");
    // First 6 bytes are 0xFF.
    for (let i = 0; i < 6; i++) assert.equal(packet[i], 0xff, `header byte ${i}`);
    // The MAC bytes repeat 16 times starting at offset 6.
    const expected = Buffer.from("AABBCCDDEEFF", "hex");
    for (let r = 0; r < 16; r++) {
      for (let b = 0; b < 6; b++) {
        assert.equal(packet[6 + r * 6 + b], expected[b], `repeat ${r} byte ${b}`);
      }
    }
  });

  it("accepts MAC addresses with hyphens or no separators", () => {
    const colon = buildMagicPacket("11:22:33:44:55:66");
    const hyphen = buildMagicPacket("11-22-33-44-55-66");
    const bare = buildMagicPacket("112233445566");
    assert.ok(colon && hyphen && bare, "all formats accepted");
    assert.deepEqual(colon, hyphen, "colon and hyphen produce the same packet");
    assert.deepEqual(colon, bare, "bare and colon produce the same packet");
  });

  it("returns undefined for an invalid MAC address", () => {
    assert.equal(buildMagicPacket(""), undefined, "empty string");
    assert.equal(buildMagicPacket("GG:HH:II:JJ:KK:LL"), undefined, "non-hex characters");
    assert.equal(buildMagicPacket("AA:BB:CC:DD:EE"), undefined, "too short");
    assert.equal(buildMagicPacket("AA:BB:CC:DD:EE:FF:00"), undefined, "too long");
  });

  it("exports the standard WoL port", () => {
    assert.equal(WOL_PORT, 9, "WoL uses UDP port 9");
  });
});