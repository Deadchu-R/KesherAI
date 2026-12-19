import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { noteUrl, pruneQuarantine, quarantineFile, QUARANTINE_KEEP_MS, type QuarantineNote } from "./quarantine.js";

test("a bad file is moved aside with a note; the URL loses its signed query", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-q-"));
  try {
    const part = join(dir, "m.gguf.part");
    await writeFile(part, "broken bytes");
    const q = join(dir, ".quarantine");
    const kept = await quarantineFile(part, q, { file: join(dir, "chat", "m.gguf"), url: "https://cdn.example.invalid/x/m.gguf?X-Amz-Signature=secret#f", expected: "a".repeat(64), actual: "b".repeat(64), size: 12 });
    assert.ok(kept?.endsWith(".bad"));
    assert.equal(await readFile(kept!, "utf8"), "broken bytes");
    const note = JSON.parse(await readFile(`${kept}.json`, "utf8")) as QuarantineNote;
    assert.equal(note.file, "m.gguf");
    assert.equal(note.url, "https://cdn.example.invalid/x/m.gguf");
    assert.equal(note.actual, "b".repeat(64));
    assert.deepEqual((await readdir(dir)).sort(), [".quarantine"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a file that cannot be moved is deleted, never left in place", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-q-"));
  try {
    const part = join(dir, "m.part");
    await writeFile(part, "x");
    // The quarantine "folder" is a file: the move fails.
    await writeFile(join(dir, "blocked"), "");
    assert.equal(await quarantineFile(part, join(dir, "blocked"), { file: "m.gguf", url: "", expected: "", actual: "", size: 1 }), undefined);
    assert.deepEqual(await readdir(dir), ["blocked"]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("prune removes files older than the keep time, with their notes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-q-"));
  try {
    await writeFile(join(dir, "old.bad"), "x");
    await writeFile(join(dir, "old.bad.json"), "{}");
    await writeFile(join(dir, "new.bad"), "x");
    await writeFile(join(dir, "other.txt"), "x");
    const past = (Date.now() - QUARANTINE_KEEP_MS - 60_000) / 1000;
    await utimes(join(dir, "old.bad"), past, past);
    assert.equal(await pruneQuarantine(dir), 1);
    assert.deepEqual((await readdir(dir)).sort(), ["new.bad", "other.txt"]);
    assert.equal(await pruneQuarantine(join(dir, "missing")), 0);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("noteUrl keeps origin and path only", () => {
  assert.equal(noteUrl("https://huggingface.co/o/r/resolve/main/a.gguf?download=true"), "https://huggingface.co/o/r/resolve/main/a.gguf");
  assert.equal(noteUrl("not a url"), "");
});
