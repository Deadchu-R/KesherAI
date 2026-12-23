import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { generateIdentity, hashBytes, identityFromSeed, KesherNet, linkPair, type NetDiscovery } from "./kesher-net.js";

/** Discovery that finds a peer by EndpointId and connects it to that node in memory. */
function discoveryTo(nodes: KesherNet[]): NetDiscovery {
  return {
    async dial(peerId) {
      const target = nodes.find((n) => n.id === peerId);
      if (!target) return null;
      const [a, b] = linkPair();
      void target.accept(b);
      return a;
    },
  };
}

test("allowlisted peers authenticate, then sync a thread and a 5 MB blob", async () => {
  const ia = generateIdentity();
  const ib = generateIdentity();
  const a = new KesherNet(ia, [ib.id]);
  const b = new KesherNet(ib, [ia.id]);
  const image = randomBytes(5 * 1024 * 1024);
  const hash = a.addBlob(image);
  a.post("t1", "one", [], "2026-12-01T10:00:00.000Z");
  a.post("t1", "two with image", [hash], "2026-12-01T10:01:00.000Z");
  b.post("t1", "reply from b", [], "2026-12-01T10:02:00.000Z");
  assert.equal(await a.connect(ib.id, discoveryTo([b])), true);
  assert.equal(await b.waitForBlob(hash), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(a.thread("t1").map((m) => m.text), ["one", "two with image", "reply from b"]);
  assert.deepEqual(b.thread("t1").map((m) => m.text), ["one", "two with image", "reply from b"]);
  assert.equal(hashBytes(b.getBlob(hash)!), hash);
  assert.deepEqual(b.connectedPeers(), [ia.id]);
  // Live gossip after connect.
  b.post("t1", "later", [], "2026-12-01T10:03:00.000Z");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(a.thread("t1").at(-1)?.text, "later");
});

test("a peer that is not on the allowlist is refused on both sides", async () => {
  const ia = generateIdentity();
  const ib = generateIdentity();
  const a = new KesherNet(ia, [ib.id]);
  const b = new KesherNet(ib, []);
  assert.equal(await a.connect(ib.id, discoveryTo([b])), false);
  assert.deepEqual(a.connectedPeers(), []);
  assert.deepEqual(b.connectedPeers(), []);
  assert.equal(await a.connect("0".repeat(64), discoveryTo([b])), false);
});

test("a peer that claims an allowed id without its key is refused", async () => {
  const ia = generateIdentity();
  const ib = generateIdentity();
  const a = new KesherNet(ia, [ib.id]);
  const [x, y] = linkPair();
  const accepted = a.accept(y);
  // Impostor says it is B but cannot sign with B's key.
  x.onFrame(() => undefined);
  x.send({ t: "hello", id: ib.id, nonce: "00" });
  x.send({ t: "proof", sig: Buffer.alloc(64).toString("base64") });
  assert.equal(await accepted, false);
});

test("the same seed gives the same EndpointId", () => {
  const seed = randomBytes(32).toString("hex");
  assert.equal(identityFromSeed(seed).id, identityFromSeed(seed).id);
  assert.match(generateIdentity().id, /^[0-9a-f]{64}$/);
});
