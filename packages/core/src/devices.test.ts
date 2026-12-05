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

test("the magic packet is 6 x FF and the MAC address 16 times", () => {
  const p = magicPacket("01:23:45:67:89:ab");
  assert.equal(p.length, 102);
  const mac = [0x01, 0x23, 0x45, 0x67, 0x89, 0xab];
  assert.deepEqual([...p.subarray(0, 6)], [0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  for (let r = 0; r < 16; r++) assert.deepEqual([...p.subarray(6 + r * 6, 12 + r * 6)], mac, `repeat ${r}`);
});

test("dashes and any case work; anything else is not a MAC address", () => {
  assert.deepEqual([...magicPacket("AA-BB-CC-DD-EE-FF").subarray(6, 12)], [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
  assert.throws(() => magicPacket("01:23:45:67:89"));
  assert.throws(() => magicPacket("01:23:45:67:89:zz"));
  assert.throws(() => magicPacket("not-a-mac"));
});

test("sendMagicPacket puts those bytes on the port it is given", async () => {
  const recv = createSocket({ type: "udp4", reuseAddr: true });
  const port = await new Promise<number>((resolve, reject) => {
    recv.once("error", reject);
    recv.bind(0, "127.0.0.1", () => resolve(recv.address().port));
  });
  try {
    await sendMagicPacket("01:23:45:67:89:ab", "127.0.0.1", port);
    const buf = await new Promise<Buffer>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("no packet arrived")), 3000);
      t.unref();
      recv.once("message", (m) => {
        clearTimeout(t);
        resolve(m);
      });
    });
    assert.deepEqual([...buf], [...magicPacket("01:23:45:67:89:ab")]);
  } finally {
    try {
      recv.close();
    } catch {
      // already closed
    }
  }
});
