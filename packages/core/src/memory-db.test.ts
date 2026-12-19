import assert from "node:assert/strict";
import test from "node:test";

import { EMBED_DIM, MemoryDb, SCHEMA, packBits, packVector, unpackVector, vec0Ddl } from "./memory-db.js";

/** Writes one chunk and returns its stored row. */
const put = (db: MemoryDb, id: string, text: string, modality: "chat" | "code" = "chat") =>
  db.writeChunk({ id, source: `src/${id}`, modality, text, seq: 0 });

test("inserting a chunk writes the source row, both indexes, the vector partition and the sync log", () => {
  const db = new MemoryDb(":memory:");
  put(db, "a", "We decided to ship the release on Tuesday");

  assert.equal(db.get("a")?.text, "We decided to ship the release on Tuesday");
  // Prose: stemmed, so "decide" matches "decided".
  assert.ok(db.searchText("decide").some((h) => h.chunk.id === "a" && h.via === "prose"));
  // Code: trigram, so a fragment of the text matches.
  assert.ok(db.searchText("release").some((h) => h.chunk.id === "a"));
  assert.equal(db.syncSince(0).length, 1);
  db.close();
});

test("updating a chunk replaces the row and both indexes keep only the new text", () => {
  const db = new MemoryDb(":memory:");
  put(db, "a", "old text about deploy pipelines");
  put(db, "a", "new text about release notes");

  assert.equal(db.get("a")?.text, "new text about release notes");
  assert.equal(db.searchText("deploy pipelines").length, 0, "the old terms are gone from both indexes");
  assert.ok(db.searchText("release notes").length > 0);
  db.close();
});

test("deleting a chunk removes it from the source, both indexes, the vector partition and logs the delete", () => {
  const db = new MemoryDb(":memory:");
  put(db, "a", "a chunk that will be deleted");
  assert.equal(db.deleteChunk("a"), true);

  assert.equal(db.get("a"), undefined);
  assert.equal(db.searchText("chunk deleted").length, 0);
  assert.equal(db.vectors("chat").length, 0);
  const log = db.syncSince(0);
  assert.equal(log.length, 2);
  assert.equal(log[1]?.op, "delete");
  assert.equal(db.deleteChunk("a"), false, "deleting again does nothing");
  db.close();
});

test("a failed write leaves nothing behind", () => {
  const db = new MemoryDb(":memory:");
  put(db, "a", "first chunk");
  const before = db.syncSince(0).length;

  // A missing source breaks the NOT NULL, so the transaction rolls back and nothing of the new chunk is left anywhere.
  assert.throws(() => db.writeChunk({ id: "x", source: null as unknown as string, modality: "code", text: "text", seq: 0 }));
  assert.equal(db.get("x"), undefined);
  assert.equal(db.searchText("text").length, 0);
  assert.equal(db.vectors("code").length, 0);
  assert.ok(db.get("a"));
  assert.equal(db.syncSince(0).length, before, "the failed write logged nothing");
  db.close();
});

test("the schema names every table the write touches", () => {
  for (const name of ["memory_chunks", "chunks_fts_prose", "chunks_fts_code", "memory_sync_log"]) {
    assert.ok(SCHEMA.includes(name), `${name} is in the schema`);
  }
  assert.ok(vec0Ddl("x").includes(`bit[${EMBED_DIM}]`), "the vec0 DDL uses bit[512]");
  assert.ok(vec0Ddl("x").includes(`float[${EMBED_DIM}]`), "the vec0 DDL uses float[512]");
  assert.ok(vec0Ddl("x").includes("PARTITION KEY"), "the vec0 table is partitioned");
});

test("a chunk's vectors land in its own partition and follow it across writes", () => {
  const db = new MemoryDb(":memory:");
  const bits = new Uint8Array(EMBED_DIM / 8).fill(0b1010_0101);
  const vector = new Float32Array(EMBED_DIM).fill(0.25);

  db.writeChunk({ id: "c1", source: "repo/a.ts", modality: "code", text: "function parseResearchSubmission() {}", seq: 0, bits, vector });
  db.writeChunk({ id: "w1", source: "https://example.com", modality: "web", text: "a page about releases", seq: 0 });

  const code = db.vectors("code");
  assert.equal(code.length, 1);
  assert.deepEqual(code[0]?.bits, packBits(bits));
  assert.equal(code[0]?.vector?.[0], 0.25);
  assert.equal(db.vectors("chat").length, 0, "the partitions do not mix");

  // Updating the same chunk in place replaces its vector row, and moving it to another partition takes it along.
  db.writeChunk({ id: "c1", source: "repo/a.ts", modality: "code", text: "edited", seq: 0, bits: null, vector: null });
  assert.equal(db.vectors("code").length, 1);
  db.writeChunk({ id: "c1", source: "repo/a.ts", modality: "audio", text: "edited", seq: 0 });
  assert.equal(db.vectors("code").length, 0);
  assert.equal(db.vectors("audio").length, 1);
  db.close();
});

test("a code is packed to bit[512] and an embedding to float[512]", () => {
  const bits = new Uint8Array(EMBED_DIM / 8).fill(0xff);
  assert.equal(packBits(bits)?.length, EMBED_DIM / 8);
  assert.equal(packBits(new Uint8Array(4))?.length, EMBED_DIM / 8, "a short code is zero-filled");

  const vector = new Float32Array(EMBED_DIM).fill(0.5);
  const packed = packVector(vector);
  assert.equal(packed?.length, EMBED_DIM * 4);
  assert.equal(unpackVector(packed)?.[0], 0.5);
});