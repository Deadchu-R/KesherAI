import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, mkdir, readdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Knowledge, knowledgeTools, passagesOf, rank, words } from "./knowledge.js";

test("words drop Hebrew prefixes and short bits", () => {
  assert.deepEqual(words("והמשחק בית, a Unity-6"), ["והמשחק", "המשחק", "משחק", "בית", "unity-6"]);
});

test("passages are cut near the size with some overlap", () => {
  const text = Array.from({ length: 40 }, (_, i) => `Sentence number ${i} talks about things.`).join(" ");
  const parts = passagesOf(text, 300);
  assert.ok(parts.length > 4);
  assert.ok(parts.every((p) => p.length <= 320));
});

test("BM25 puts the passage about the question first", () => {
  const hits = rank([{ text: "The cat sat on the mat." }, { text: "Refunds are paid within 14 days of the request." }, { text: "Days are long in summer." }], "refund within how many days");
  assert.match(hits[0]!.text, /Refunds/);
});

test("a folder is indexed, searched with sources, and updated when files change", async () => {
  const data = await mkdtemp(join(tmpdir(), "kesher-kb-"));
  const docs = await mkdtemp(join(tmpdir(), "kesher-docs-"));
  await mkdir(join(docs, "sub"));
  await writeFile(join(docs, "policy.md"), "# Policy\n\nמדיניות החזרים: החזר כספי תוך 14 ימים.");
  await writeFile(join(docs, "sub", "notes.txt"), "The build server is called Atlas.");
  await mkdir(join(docs, "node_modules"));
  await writeFile(join(docs, "node_modules", "x.txt"), "Atlas Atlas Atlas");
  const k = new Knowledge(data);
  const base = await k.save({ name: "Work", folders: [docs] });
  await k.reindex(base.id);
  const hits = await k.search("atlas");
  assert.equal(hits.length, 1);
  assert.match(hits[0]!.source, /notes\.txt/);
  assert.equal((await k.search("החזרים", "work"))[0]?.source, "policy.md");
  const [tool] = knowledgeTools(k);
  assert.match(String((await tool!.run({ query: "Atlas" }, {} as never)).output), /notes\.txt, p\. 1/);
  await writeFile(join(docs, "sub", "notes.txt"), "The build server is now Hermes.");
  await k.reindex(base.id);
  assert.equal((await k.search("atlas")).length, 0);
  assert.equal((await k.list())[0]?.files, 2);
  const again = new Knowledge(data);
  assert.equal((await again.search("hermes")).length, 1);
  k.close();
  again.close();
  await k.remove(base.id);
  assert.equal(knowledgeTools(k).length, 0);
});

test("search by meaning finds a passage that shares no words with the question", async () => {
  const data = await mkdtemp(join(tmpdir(), "kesher-kbv-"));
  const docs = await mkdtemp(join(tmpdir(), "kesher-docsv-"));
  await writeFile(join(docs, "refunds.md"), "Customers may request a reimbursement within fourteen days.");
  await writeFile(join(docs, "office.md"), "The office opens at nine in the morning.");
  // A toy "model": one dimension per idea.
  const ideas = [/reimburse|money back|refund/i, /office|morning|open/i];
  const calls: string[] = [];
  const k = new Knowledge(data, () => ({ id: "toy", embed: async (texts, kind) => (calls.push(kind), texts.map((t) => ideas.map((re) => (re.test(t) ? 1 : 0)))) }));
  const b = await k.save({ name: "Docs", folders: [docs] });
  await k.reindex(b.id);
  assert.equal((await k.list())[0]?.embedded, 2);
  const hits = await k.search("how do I get my money back?");
  assert.equal(hits[0]?.source, "refunds.md");
  assert.ok(calls.includes("doc") && calls.includes("query"));
  k.close();
});

test("vectors from an older embedding model are not used against a new model's question", async () => {
  const data = await mkdtemp(join(tmpdir(), "kesher-kb-"));
  const docs = await mkdtemp(join(tmpdir(), "kesher-docs-"));
  await writeFile(join(docs, "a.txt"), "Reading a file line by line in Python uses a for loop over the file object.");
  await writeFile(join(docs, "b.txt"), "Texture compression settings for the editor icons.");
  // The old model puts every passage right next to any question; the new one has other dimensions.
  let model: { id: string; embed: (t: string[], kind: "query" | "doc") => Promise<number[][]> } = { id: "old", embed: async (t) => t.map(() => [1, 0]) };
  const k = new Knowledge(data, () => model);
  const base = await k.save({ name: "Docs", folders: [docs] });
  await k.reindex(base.id);
  model = { id: "new", embed: async (t) => t.map(() => [0, 0, 1]) };
  const hits = await k.search("python file line by line");
  assert.match(hits[0]!.source, /a\.txt/, "words still find it; the old vectors are left out");
  assert.equal(hits.length, 1);
});

test("pictures: described once by the local vision model and found by search; they wait while a chat works or without one", async () => {
  const data = await mkdtemp(join(tmpdir(), "kesher-kb-"));
  const docs = await mkdtemp(join(tmpdir(), "kesher-docs-"));
  await writeFile(join(docs, "whiteboard.jpg"), Buffer.from([0xff, 0xd8, 0xff, 1, 2, 3]));
  await writeFile(join(docs, "plan.md"), "Release plan");
  let busy = true;
  let seesPictures = false;
  const asked: string[] = [];
  const k = new Knowledge(data, () => undefined, {
    describe: async () => (seesPictures ? async (_d, mime) => (asked.push(mime), "A whiteboard with the sprint goals: ship the inventory screen by Friday.") : undefined),
    busy: () => busy,
  });
  const base = await k.save({ name: "Team", folders: [docs] });
  await k.reindex(base.id);
  assert.equal(asked.length, 0, "a chat is working: the picture waits");
  busy = false;
  await k.reindex(base.id);
  assert.equal(asked.length, 0, "no local vision model: the picture waits");
  seesPictures = true;
  await k.reindex(base.id);
  assert.deepEqual(asked, ["image/jpeg"]);
  const hit = (await k.search("inventory screen friday"))[0];
  assert.equal(hit?.source, "whiteboard.jpg");
  assert.match(hit!.text, /^Picture whiteboard\.jpg: A whiteboard/);
  await k.reindex(base.id);
  assert.equal(asked.length, 1, "described once (until the file changes)");
  k.close();
});

test("a reindex with nothing changed writes no new generation; a change or a deleted file does", async () => {
  const data = await mkdtemp(join(tmpdir(), "kesher-kbg-"));
  const docs = await mkdtemp(join(tmpdir(), "kesher-docsg-"));
  await writeFile(join(docs, "a.txt"), "first file");
  await writeFile(join(docs, "b.txt"), "second file");
  const k = new Knowledge(data);
  const base = await k.save({ name: "Gen", folders: [docs] });
  await k.reindex(base.id);
  const gens = async () => (await readdir(data)).filter((n) => n.endsWith(".idx"));
  const first = await gens();
  await k.reindex(base.id);
  assert.deepEqual(await gens(), first, "unchanged: the same generation");
  const { rm: remove } = await import("node:fs/promises");
  await remove(join(docs, "b.txt"));
  await k.reindex(base.id);
  assert.notDeepEqual(await gens(), first);
  assert.equal((await k.list())[0]?.files, 1);
  assert.equal((await k.search("second")).length, 0);
  k.close();
});

/** Writes `bases.json` for one base, so a new Knowledge finds it. */
async function oneBase(dir: string, id: string, folders: string[] = []) {
  await writeFile(join(dir, "bases.json"), JSON.stringify([{ id, name: "Old", folders, urls: [], createdAt: "2026-01-01" }]));
}

test("loading does not embed (no model starts with KesherAI); the first search starts the catch-up", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-kc-"));
  const docs = await mkdtemp(join(tmpdir(), "kesher-kc-docs-"));
  await writeFile(join(docs, "a.txt"), "The build server is called Atlas.");
  await oneBase(dir, "d", [docs]);
  let embeds = 0;
  const k = new Knowledge(dir, () => ({ id: "toy", embed: async (t) => (embeds++, t.map(() => [0.6, 0.8])) }));
  await k.load();
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(embeds, 0);
  await k.search("Atlas");
  for (let i = 0; i < 50 && !embeds; i++) await new Promise((r) => setTimeout(r, 50));
  assert.ok(embeds > 0);
  k.close();
});

test("an old index (format 0: vectors in the JSON) moves to the streamed format and still finds by words and meaning", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-kx-"));
  await oneBase(dir, "b");
  // Keys with backslashes, quotes and Hebrew, so the scanner's string handling is tried.
  const key = 'C:\\docs\\"מסמך".txt';
  await writeFile(join(dir, "b.json"), JSON.stringify({ files: { [key]: { mtime: 1, size: 2, passages: [{ source: "a.txt", page: 1, text: "refund policy", vec: [0.6, 0.8] }, { source: "a.txt", page: 2, text: "no vector here" }] } }, vecModel: "toy" }));
  const k = new Knowledge(dir, () => ({ id: "toy", embed: async (t) => t.map(() => [0.6, 0.8]) }), {}, { reindexOnLoad: false });
  await k.load();
  const names = await readdir(dir);
  assert.ok(!names.includes("b.json"), names.join(","));
  assert.ok(names.includes("b.man.json") && names.includes("b.1.idx") && names.includes("b.1.vec"));
  assert.equal((await stat(join(dir, "b.1.vec"))).size, 8);
  const [info] = await k.list();
  assert.equal(info?.passages, 2);
  assert.equal(info?.embedded, 1);
  const hits = await k.search("no vector");
  assert.equal(hits[0]?.text, "no vector here");
  k.close();
});

test("an old index (format 1: vectors in <id>.vec) keeps its vectors file and its places", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-kx1-"));
  await oneBase(dir, "c");
  await writeFile(join(dir, "c.json"), JSON.stringify({ files: { "x.txt": { mtime: 1, size: 2, passages: [{ source: "x.txt", page: 1, text: "alpha", vi: 0 }, { source: "x.txt", page: 2, text: "beta", vi: 1 }] } }, dim: 2, vecModel: "toy" }));
  await writeFile(join(dir, "c.vec"), Buffer.from(new Float32Array([1, 0, 0, 1]).buffer));
  const k = new Knowledge(dir, () => ({ id: "toy", embed: async () => [[0, 1]] }), {}, { reindexOnLoad: false });
  await k.load();
  assert.ok(!(await readdir(dir)).includes("c.vec"));
  // The question's vector is [0, 1]: by meaning "beta" (place 1) is the nearest.
  const hits = await k.search("zzz unrelated");
  assert.equal(hits[0]?.text, "beta");
  k.close();
});

test("a big index stays on disk: loading and searching keep the heap far under the index's size", { timeout: 120_000 }, async () => {
  const { getHeapStatistics, setFlagsFromString } = await import("node:v8");
  const { runInNewContext } = await import("node:vm");
  setFlagsFromString("--expose-gc");
  const gc = (global.gc ?? runInNewContext("gc")) as () => void;
  const { open } = await import("node:fs/promises");
  const dir = await mkdtemp(join(tmpdir(), "kesher-kbig-"));
  await oneBase(dir, "big");
  // An old-format index of ~150 MB of text (60,000 files x 2 passages of ~1,250 characters): as one JSON.parse it took
  // several times its size in the heap; streamed, the app holds only the manifest.
  const fh = await open(join(dir, "big.json"), "w");
  const filler = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor ".repeat(16);
  await fh.write('{"files":{');
  const FILES = 60_000;
  let part: string[] = [];
  for (let i = 0; i < FILES; i++) {
    const text = (n: number) => `${filler} doc${i} part${n}${i === 4242 ? " needle-word" : ""}`;
    part.push(`${i ? "," : ""}${JSON.stringify(`f${i}.txt`)}:${JSON.stringify({ mtime: 1, size: 2, passages: [{ source: `f${i}.txt`, page: 1, text: text(1) }, { source: `f${i}.txt`, page: 2, text: text(2) }] })}`);
    if (part.length === 2000) {
      await fh.write(part.join(""));
      part = [];
    }
  }
  await fh.write(`${part.join("")}},"indexedAt":"2026-01-01"}`);
  await fh.close();
  const size = (await stat(join(dir, "big.json"))).size;
  assert.ok(size > 140 * 1024 ** 2, `index is ${size} bytes`);
  const heap = () => getHeapStatistics().used_heap_size / 1024 ** 2;
  gc();
  const before = heap();
  const k = new Knowledge(dir, undefined, {}, { reindexOnLoad: false });
  await k.load();
  gc();
  // What stays after the load (the old way kept every passage: ~340 MB for this index, measured).
  const kept = heap() - before;
  let peak = heap();
  const sample = setInterval(() => (peak = Math.max(peak, heap())), 5);
  const hits = await k.search("needle-word");
  clearInterval(sample);
  const searchGrew = peak - before - kept;
  assert.equal(hits[0]?.source, "f4242.txt");
  assert.equal((await k.list())[0]?.passages, FILES * 2);
  assert.ok(kept < 40, `the loaded index keeps ${Math.round(kept)} MB for a ${Math.round(size / 1024 ** 2)} MB index`);
  assert.ok(searchGrew < 80, `a search grew the heap by ${Math.round(searchGrew)} MB`);
  k.close();
});

test("a base's size counts its index files, and a base without the vectors file still has one", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kb-size-"));
  await writeFile(join(dir, "a.json"), "x".repeat(100));
  const k = new Knowledge(dir);
  assert.equal(await k.baseSize("a"), 100);
  await writeFile(join(dir, "a.vec"), "y".repeat(50));
  assert.equal(await k.baseSize("a"), 150);
  assert.equal(await k.baseSize("none"), 0);
});

test("a reindex stopped by an embedding error resumes from its last checkpoint instead of embedding everything again", async () => {
  const data = await mkdtemp(join(tmpdir(), "kesher-kbr-"));
  const docs = await mkdtemp(join(tmpdir(), "kesher-docsr-"));
  for (let i = 0; i < 200; i++) await writeFile(join(docs, `f${i}.txt`), `note number ${i} about item${i}`);
  let embedded = 0;
  let failAfter = 6;
  const embedder = { id: "toy", embed: async (t: string[]) => {
    if (failAfter-- <= 0) throw new Error("model went away");
    embedded += t.length;
    return t.map(() => [0.6, 0.8]);
  } };
  const k = new Knowledge(data, () => embedder, {}, { reindexOnLoad: false, checkpointVectors: 10 });
  const base = await k.save({ name: "Big", folders: [docs] });
  await k.reindex(base.id);
  const info = (await k.list())[0];
  assert.match(info?.error ?? "", /model went away/);
  assert.ok((await readdir(data)).includes(`${base.id}.part.json`), "the checkpoint stays for the next pass");
  const before = embedded;
  assert.ok(before >= 64 && before < 200, `some were embedded before the error (${before})`);
  // The next pass (or the next start: a new Knowledge on the same folder) goes on from the checkpoint.
  failAfter = Infinity;
  embedded = 0;
  const again = new Knowledge(data, () => embedder, {}, { reindexOnLoad: false, checkpointVectors: 10 });
  await again.load();
  await again.reindex(base.id);
  const done = (await again.list())[0];
  assert.ok(!done?.error);
  assert.equal(done?.files, 200);
  assert.equal(done?.embedded, 200);
  assert.ok(embedded <= 200 - 64, `only the rest was embedded (${embedded})`);
  assert.equal((await again.search("item137")).length > 0, true);
  const names = await readdir(data);
  assert.ok(!names.includes(`${base.id}.part.json`), "no checkpoint after the run ends");
  assert.equal(names.filter((n) => n.endsWith(".idx")).length, 1, "one generation left");
  k.close();
  again.close();
});
