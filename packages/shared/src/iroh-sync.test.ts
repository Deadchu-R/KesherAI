import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SyncEngine } from "./iroh-sync.js";

const h = (d: Uint8Array) => createHash("sha256").update(d).digest("hex");

test("100 messages and a 5 MB image sync offline-to-online", async () => {
  const a = new SyncEngine("a", h);
  const b = new SyncEngine("b", h);
  const img = new Uint8Array(5 * 1024 * 1024).map((_, i) => (i * 31) & 255);
  const hash = a.putBlob(img);
  let parent: string | undefined;
  for (let i = 0; i < 100; i++) {
    a.write("msg", `m${i}`, `hello ${i}`, { parent, blobs: i === 50 ? [hash] : undefined });
    parent = `m${i}`;
  }
  const r = await b.syncWith(a);
  assert.equal(r.opsApplied, 100);
  assert.equal(r.blobsFetched, 1);
  assert.equal(b.messages().length, 100);
  assert.deepEqual(b.getBlob(hash), img);
  assert.equal((await b.syncWith(a)).opsApplied, 0, "second round is a no-op");
});

test("concurrent settings converge (last writer wins) and message order is identical", async () => {
  const a = new SyncEngine("a", h);
  const b = new SyncEngine("b", h);
  a.write("setting", "theme", "dark");
  b.write("setting", "theme", "light");
  a.write("msg", "x", "from a");
  b.write("msg", "y", "from b");
  await a.syncWith(b);
  assert.equal(a.setting("theme"), b.setting("theme"));
  assert.deepEqual(a.messages().map((m) => m.id), b.messages().map((m) => m.id));
});

test("a corrupted or missing blob is reported and not stored", async () => {
  const a = new SyncEngine("a", h);
  const b = new SyncEngine("b", h);
  const hash = a.putBlob(new Uint8Array([1, 2, 3]));
  a.write("msg", "m", "x", { blobs: [hash, "deadbeef"] });
  const bad = {
    deltaSince: a.deltaSince.bind(a),
    blobInfo: a.blobInfo.bind(a),
    blobChunk: async () => new Uint8Array([9, 9, 9]),
  };
  const r = await b.pullFrom(bad);
  assert.equal(r.blobsFetched, 0);
  assert.equal(r.blobsFailed.length, 2);
  assert.equal(b.getBlob(hash), undefined);
});
