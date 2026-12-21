import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { SyncEngine } from "./iroh-sync.js";
import { decodeFrame, encodeFrame, serveFrame } from "./iroh-wire.js";

const h = (d: Uint8Array) => createHash("sha256").update(d).digest("hex");

test("sync over the frame wire: 100 messages and a 5 MB image", async () => {
  const a = new SyncEngine("a", h);
  const b = new SyncEngine("b", h);
  const img = new Uint8Array(5 * 1024 * 1024).map((_, i) => (i * 7) & 255);
  const hash = a.putBlob(img);
  for (let i = 0; i < 100; i++) a.write("msg", `m${i}`, `hi ${i}`, { blobs: i === 3 ? [hash] : undefined });
  const r = await b.syncOverWire((f) => a.serveWire(f));
  assert.equal(r.opsApplied, 100);
  assert.equal(r.blobsFetched, 1);
  assert.deepEqual(r.blobsFailed, []);
});

test("bad frames are rejected", async () => {
  assert.throws(() => decodeFrame(new Uint8Array(2)));
  const res = decodeFrame(await serveFrame(new SyncEngine("a", h), encodeFrame({ t: "nope" }))) as { ok: boolean };
  assert.equal(res.ok, false);
});
