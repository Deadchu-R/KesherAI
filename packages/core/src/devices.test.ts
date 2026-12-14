import { test } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { magicPacket, mergeSynced, sendMagicPacket, type DevicesConfig } from "./devices.js";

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

test("CH-15: two registered fake devices; heavy work leaves the laptop on battery for the PC", async () => {
  const { Devices } = await import("./devices.js");
  let power: "ac" | "battery" = "battery";
  const d = new Devices({
    config: { id: "me", share: false, syncSettings: false, stamps: {} },
    remote: { enabled: false, anywhere: false },
    port: () => 7420,
    providers: () => [],
    addProvider: async () => undefined,
    registry: { setAway: () => undefined, get: () => undefined } as never,
    google: { connected: false } as never,
    mcp: {} as never,
    tunnelUrl: () => undefined,
    startTunnel: async () => undefined,
    gpu: async () => undefined,
    profile: async () => ({ ramMb: 16384, vramMb: 8192, battery: true, power }),
    version: async () => "0",
    save: async () => undefined,
  });
  const inner = d as unknown as { views: Array<Record<string, unknown>> };
  inner.views = [
    { id: "pc", name: "Desk-PC", me: false, online: true, profile: { ramMb: 65536, vramMb: 24576, power: "ac" } },
    { id: "old", name: "Old-PC", me: false, online: true, profile: { ramMb: 32768, vramMb: 8192, power: "ac" } },
  ];
  assert.deepEqual(await d.target({ kind: "chat", modelB: 3 }).then((t) => [t.target, t.reason]), ["here", "light"]);
  const img = await d.target({ kind: "image" });
  assert.deepEqual([img.target, img.reason, img.name], ["peer", "battery", "Desk-PC"], "the most graphics memory wins");
  power = "ac";
  assert.deepEqual(await d.target({ kind: "image" }).then((t) => t.target), "here", "plugged in with 8 GB: runs here");
  assert.deepEqual(await d.target({ kind: "video", minVramMb: 16000 }).then((t) => [t.target, t.reason, t.name]), ["peer", "low-vram", "Desk-PC"]);
  inner.views[0]!.asleepSince = "2026-12-07T10:00:00Z";
  assert.deepEqual(await d.target({ kind: "video", minVramMb: 16000 }).then((t) => [t.target, t.reason]), ["none", "low-vram"], "the PC is asleep and the old one is too small");
  d.close();
});

test("the Wake-on-LAN magic packet is 6 x 0xff and the MAC 16 times (102 bytes)", () => {
  const p = magicPacket("aa:bb:cc:dd:ee:ff");
  assert.ok(p);
  assert.equal(p.length, 102);
  assert.deepEqual([...p.subarray(0, 6)], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  const mac = [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff];
  for (let i = 0; i < 16; i++) assert.deepEqual([...p.subarray(6 + i * 6, 12 + i * 6)], mac);
});

test("the magic packet takes a MAC with dashes, uppercase, or no separator - and nothing else", () => {
  const dash = magicPacket("AA-BB-CC-DD-EE-FF");
  const bare = magicPacket("aabbccddeeff");
  assert.ok(dash);
  assert.ok(bare);
  assert.deepEqual([...dash], [...bare]);
  assert.equal(magicPacket("aa:bb:cc:dd:ee"), undefined);
  assert.equal(magicPacket("gg:bb:cc:dd:ee:ff"), undefined);
  assert.equal(magicPacket(""), undefined);
});

test("CH-16: sendMagicPacket sends exactly those bytes to the given address and port", async () => {
  const listener = createSocket({ type: "udp4", reuseAddr: true });
  await new Promise<void>((resolve, reject) => {
    listener.once("error", reject);
    listener.bind(0, "127.0.0.1", () => resolve());
  });
  try {
    const expected = magicPacket("aa:bb:cc:dd:ee:ff");
    assert.ok(expected);
    const got = new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("no packet within 3 s")), 3000);
      listener.once("message", (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
    });
    assert.equal(await sendMagicPacket("aa:bb:cc:dd:ee:ff", ["127.0.0.1"], listener.address().port), true);
    assert.ok((await got).equals(expected));
  } finally {
    listener.close();
  }
});

test("CH-16: sendMagicPacket refuses a MAC address that is not one", async () => {
  assert.equal(await sendMagicPacket("not-a-mac", ["127.0.0.1"], 9), false);
});
