import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelStore } from "./model-store.js";

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

async function withDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-store-"));
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("a checked file goes in once; a second copy becomes a link to it", () => withDir(async (dir) => {
  const store = new ModelStore(join(dir, ".store"));
  const body = Buffer.from("fake model weights");
  const a = join(dir, "chat", "owner", "repo", "m-Q4_K_M.gguf");
  const b = join(dir, "chat", "other", "mirror", "same.gguf");
  await mkdir(join(dir, "chat", "owner", "repo"), { recursive: true });
  await mkdir(join(dir, "chat", "other", "mirror"), { recursive: true });
  await writeFile(a, body);
  await writeFile(b, body);
  assert.equal(await store.adopt(a, sha(body)), "stored");
  assert.equal(await store.adopt(a, sha(body)), "already");
  assert.equal(await store.adopt(b, sha(body).toUpperCase()), "linked");
  const [sa, sb, blob] = await Promise.all([stat(a), stat(b), stat(store.blobPath(sha(body)))]);
  assert.equal(sa.ino, sb.ino);
  assert.equal(blob.ino, sa.ino);
  assert.equal(blob.nlink, 3);
  assert.deepEqual(await readFile(b), body);
}));

test("a file the store holds is placed by a link, no download; a size mismatch is not used", () => withDir(async (dir) => {
  const store = new ModelStore(join(dir, ".store"));
  const body = Buffer.from("weights v1");
  const first = join(dir, "a.gguf");
  await writeFile(first, body);
  await store.adopt(first, sha(body));
  const dest = join(dir, "heavy", "models", "chat", "x", "y", "a.gguf");
  assert.equal(await store.place(sha(body), dest, body.length + 1), false);
  assert.equal(await store.place(sha(body), dest, body.length), true);
  assert.deepEqual(await readFile(dest), body);
  assert.equal(await store.place(sha("other"), join(dir, "b.gguf")), false);
}));

test("only real hashes name a blob", () => {
  const store = new ModelStore("/s");
  assert.throws(() => store.blobPath("../../etc/passwd"), /SHA-256/);
  assert.throws(() => store.blobPath("abc"), /SHA-256/);
});

test("a damaged blob of another size is replaced by the checked file", () => withDir(async (dir) => {
  const store = new ModelStore(join(dir, ".store"));
  const body = Buffer.from("the right bytes");
  await mkdir(join(dir, ".store", "sha256"), { recursive: true });
  await writeFile(store.blobPath(sha(body)), "cut");
  const f = join(dir, "m.gguf");
  await writeFile(f, body);
  assert.equal(await store.adopt(f, sha(body)), "stored");
  assert.deepEqual(await readFile(store.blobPath(sha(body))), body);
}));

test("deleting every model of a blob lets prune free its space", () => withDir(async (dir) => {
  const store = new ModelStore(join(dir, ".store"));
  const keep = Buffer.from("kept model");
  const gone = Buffer.from("deleted model, twelve+ bytes");
  const k = join(dir, "k.gguf");
  const g = join(dir, "g.gguf");
  await writeFile(k, keep);
  await writeFile(g, gone);
  await store.adopt(k, sha(keep));
  await store.adopt(g, sha(gone));
  await unlink(g);
  assert.deepEqual((await store.orphans()).map((o) => o.size), [gone.length]);
  assert.equal(await store.prune(), gone.length);
  assert.equal(await store.has(sha(gone)), false);
  assert.equal(await store.has(sha(keep)), true);
}));

test("a bad file that is the stored copy takes the stored copy with it", () => withDir(async (dir) => {
  const store = new ModelStore(join(dir, ".store"));
  const body = Buffer.from("bytes that rotted");
  const f = join(dir, "m.gguf");
  const other = join(dir, "other.gguf");
  await writeFile(f, body);
  await writeFile(other, Buffer.from("not the same file"));
  await store.adopt(f, sha(body));
  assert.equal(await store.dropIfSame(other, sha(body)), false);
  assert.equal(await store.dropIfSame(f, sha(body)), true);
  assert.equal(await store.has(sha(body)), false);
  assert.deepEqual(await readFile(f), body);
}));