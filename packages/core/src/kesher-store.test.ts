import assert from "node:assert/strict";
import test from "node:test";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deriveKey, ftsQuery, openKesherStore } from "./kesher-store.js";

const FAST_KDF = { memory: 1024, passes: 1, parallelism: 1 };
const DIM = 64;

function tempDir(): string {
  return mkdtempSync(join(tmpdir(), "kstore-"));
}

/** A deterministic pseudo-random generator, so the benchmark data is the same on every run. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 0x100000000;
  };
}

/** A 520-word vocabulary; chunks draw from it with a skew (common words are common), like real text. */
const WORDS = "apple river mountain kesher phone desktop agent research store vector search token cipher garden music travel eilat window market cloud"
  .split(" ")
  .concat(Array.from({ length: 500 }, (_, i) => `w${i}`));

test("ftsQuery quotes terms and drops FTS5 syntax", () => {
  assert.equal(ftsQuery('foo "bar" OR baz*'), '"foo" OR "bar" OR "or" OR "baz"');
  assert.equal(ftsQuery("  ** "), "");
  assert.equal(ftsQuery("שלום עולם"), '"שלום" OR "עולם"');
});

test("kesher-store: put, search (text + vector), delete, reopen", async () => {
  const dir = tempDir();
  try {
    const file = join(dir, "store.kdb");
    const s = await openKesherStore({ file, passphrase: "pw-1", dim: 3, kdf: FAST_KDF });
    s.put([
      { id: "a", text: "Plan a trip to Eilat with snorkeling", vector: [1, 0, 0], meta: { src: "chat" } },
      { id: "b", text: "Grocery list: apples and bread", vector: [0, 1, 0] },
      { id: "c", text: "Rust migration plan for the store", vector: [0, 0, 1] },
    ]);
    assert.equal(s.search("eilat")[0]?.id, "a");
    assert.equal(s.search("", { vector: [0, 0.1, 1] })[0]?.id, "c");
    assert.equal(s.search("plan", { vector: [0, 0, 1] })[0]?.id, "c");
    s.delete(["a"]);
    s.put([{ id: "b", text: "Bread only", vector: [0, 1, 0] }]);
    s.close();

    const raw = readFileSync(file);
    assert.equal(raw.includes(Buffer.from("Bread")), false, "no plain text on disk");
    assert.equal(raw.includes(Buffer.from("Rust migration")), false, "no plain text on disk");

    const r = await openKesherStore({ file, passphrase: "pw-1", dim: 3 });
    assert.equal(r.size, 2);
    assert.equal(r.get("a"), undefined);
    assert.equal(r.get("b")?.text, "Bread only");
    assert.equal(r.search("apples").length, 0);
    r.close();
    await assert.rejects(openKesherStore({ file, passphrase: "wrong", dim: 3 }), /wrong passphrase/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("kesher-store: rekey leaves no old-key data and the old passphrase fails", async () => {
  const dir = tempDir();
  try {
    const file = join(dir, "store.kdb");
    const s = await openKesherStore({ file, passphrase: "old-pass", dim: 2, kdf: FAST_KDF });
    s.put([{ id: "x", text: "secret note about the vault", vector: [1, 0] }]);
    s.put([{ id: "y", text: "second note", vector: [0, 1] }]);
    s.delete(["y"]);
    const before = readFileSync(file);
    const oldSalt = before.subarray(8, 24);
    const oldKey = deriveKey("old-pass", Buffer.from(oldSalt), FAST_KDF);

    s.rekey("new-pass");
    s.put([{ id: "z", text: "after rekey", vector: [1, 1] }]);
    s.close();

    const after = readFileSync(file);
    assert.equal(after.includes(oldSalt), false, "old salt is gone");
    assert.equal(after.includes(oldKey), false, "old key bytes are not in the file");
    // No old ciphertext survives: every old record (after the 36-byte header) is absent from the new file.
    assert.equal(after.includes(before.subarray(36, 36 + 32)), false, "old records are gone");
    assert.deepEqual(readdirSync(dir), ["store.kdb"], "no temp or log file left behind");
    assert.equal(existsSync(`${file}.rekey-tmp`), false);

    await assert.rejects(openKesherStore({ file, passphrase: "old-pass", dim: 2 }), /wrong passphrase/);
    const r = await openKesherStore({ file, passphrase: "new-pass", dim: 2 });
    assert.equal(r.size, 2);
    assert.equal(r.get("x")?.text, "secret note about the vault");
    assert.equal(r.get("y"), undefined);
    assert.equal(r.search("rekey")[0]?.id, "z");
    r.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("kesher-store: hybrid search median < 25ms over 50K chunks", async (t) => {
  const dir = tempDir();
  try {
    const rand = rng(42);
    const s = await openKesherStore({ file: join(dir, "bench.kdb"), passphrase: "bench", dim: DIM, kdf: FAST_KDF });
    const N = 50_000;
    const batch = [];
    for (let i = 0; i < N; i++) {
      const words = Array.from({ length: 12 }, () => WORDS[Math.floor(rand() * rand() * WORDS.length)]);
      batch.push({ id: `c${i}`, text: `${words.join(" ")} n${i}`, vector: Array.from({ length: DIM }, () => rand() - 0.5) });
      if (batch.length === 5000) s.put(batch.splice(0));
    }
    assert.equal(s.size, N);

    const times: number[] = [];
    for (let q = 0; q < 31; q++) {
      const text = `${WORDS[q % WORDS.length]} ${WORDS[(q * 7) % WORDS.length]}`;
      const vector = Array.from({ length: DIM }, () => rand() - 0.5);
      const t0 = performance.now();
      const hits = s.search(text, { vector, limit: 10 });
      times.push(performance.now() - t0);
      assert.equal(hits.length, 10);
    }
    assert.equal(s.search("n12345")[0]?.id, "c12345");
    times.sort((a, b) => a - b);
    const median = times[Math.floor(times.length / 2)];
    s.close();
    t.diagnostic(`median ${median.toFixed(2)}ms over ${N} chunks`);
    assert.ok(median < 25, `median ${median.toFixed(1)}ms`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
