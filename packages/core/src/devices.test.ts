import { test } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { mergeSynced, sendWakeOnLan, wakePacket, type DevicesConfig } from "./devices.js";

test("settings sync: new items arrive, the newer change wins, nothing ping-pongs", () => {
  const laptop: DevicesConfig["stamps"] = {};
  const pc: DevicesConfig["stamps"] = {};
  // The PC has OpenAI; the laptop has nothing yet.
  const r1 = mergeSynced({ openai: { key: "a" } }, {}, pc, "p:", 1000);
  assert.deepEqual(r1.apply, []);
  const drive = r1.merged;
  // The laptop gets it.
  const r2 = mergeSynced<{ key: string }>({}, drive, laptop, "p:", 2000);
  assert.deepEqual(r2.apply, [{ key: "a" }]);
  // Nothing changes on either side: no more work.
  assert.deepEqual(mergeSynced({ openai: { key: "a" } }, r2.merged, laptop, "p:", 3000).apply, []);
  // The laptop changes the key later: Drive takes it, and the PC applies it.
  const r3 = mergeSynced({ openai: { key: "b" } }, r2.merged, laptop, "p:", 4000);
  assert.equal(r3.merged.openai!.config.key, "b");
  const r4 = mergeSynced({ openai: { key: "a" } }, r3.merged, pc, "p:", 5000);
  assert.deepEqual(r4.apply, [{ key: "b" }]);
  assert.equal(r4.merged.openai!.config.key, "b");
});

test("the home-network signal only makes a known, unreachable computer be checked again", async () => {
  const { Devices } = await import("./devices.js");
  const d = new Devices({
    config: { id: "me", share: true, syncSettings: false, stamps: {} },
    remote: { enabled: true, anywhere: false },
    port: () => 7420,
    providers: () => [],
    addProvider: async () => undefined,
    registry: { setAway: () => undefined, get: () => undefined } as never,
    google: { connected: false } as never,
    mcp: {} as never,
    tunnelUrl: () => undefined,
    startTunnel: async () => undefined,
    gpu: async () => undefined,
    version: async () => "0",
    save: async () => undefined,
  });
  const inner = d as unknown as { entries: Array<{ id: string; name: string; platform: string; urls: string[]; token: string; updatedAt: string }>; views: Array<{ id: string; online: boolean }> };
  inner.entries = [{ id: "laptop", name: "Laptop", platform: "win32", urls: [], token: "t", updatedAt: new Date().toISOString() }];
  inner.views = [{ id: "laptop", online: false }];
  assert.equal(d.heard("not json"), false);
  assert.equal(d.heard(JSON.stringify({ t: "other", id: "laptop" })), false);
  assert.equal(d.heard(JSON.stringify({ t: "kesher-here", id: "me" })), false, "itself");
  assert.equal(d.heard(JSON.stringify({ t: "kesher-here", id: "laptop" })), true, "known and unreachable: checked again");
  assert.equal(d.heard(JSON.stringify({ t: "kesher-here", id: "laptop" })), false, "a second datagram within 10 s: no second check");
  inner.views = [{ id: "laptop", online: true }];
  assert.equal(d.heard(JSON.stringify({ t: "kesher-here", id: "laptop" })), false, "already reachable");
  assert.equal(d.heard(JSON.stringify({ t: "kesher-here", id: "new-pc" })), true, "a new computer: read the list again");
  assert.equal(d.heard(JSON.stringify({ t: "kesher-here", id: "new-pc-2" })), false, "at most once a minute");
  d.close();
});

test("Wake-on-LAN packet: six 0xFF bytes, then the MAC repeated sixteen times", () => {
  const mac = "a1:b2:c3:d4:e5:f6";
  const packet = wakePacket(mac);
  assert.equal(packet.length, 6 + 16 * 6, "102 bytes in all");
  assert.deepEqual([...packet.subarray(0, 6)], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff], "starts with six 0xFF");
  const addr = [0xa1, 0xb2, 0xc3, 0xd4, 0xe5, 0xf6];
  for (let i = 0; i < 16; i++) assert.deepEqual([...packet.subarray(6 + i * 6, 12 + i * 6)], addr, `repeat ${i + 1} of the MAC`);
  assert.deepEqual(wakePacket("a1-b2-c3-d4-e5-f6"), packet, "dashes accepted too");
  assert.throws(() => wakePacket("not-a-mac"), "not a MAC address is refused");
  assert.throws(() => wakePacket("a1:b2:c3:d4:e5"), "a short address is refused");
});

test("Wake-on-LAN: sendWakeOnLan puts exactly those bytes on the wire", async () => {
  const listener = createSocket("udp4");
  const got = new Promise<Buffer>((resolve) => listener.once("message", resolve));
  await new Promise<void>((resolve) => listener.bind(0, "127.0.0.1", resolve));
  const port = listener.address().port;
  try {
    await sendWakeOnLan("a1:b2:c3:d4:e5:f6", "127.0.0.1", port);
    const packet = await Promise.race([
      got,
      new Promise<Buffer>((_, reject) => setTimeout(() => reject(new Error("no packet arrived")), 3000)),
    ]);
    assert.deepEqual(packet, wakePacket("a1:b2:c3:d4:e5:f6"), "the datagram is the magic packet");
  } finally {
    listener.close();
  }
});
