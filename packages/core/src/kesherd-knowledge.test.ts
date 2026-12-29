import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Knowledge } from "./knowledge.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** Half a character (a passage cut inside an emoji) is U+FFFD from kesherd, as in any UTF-8 copy of the app's. */
const utf8 = (text: string) => Buffer.from(text).toString();

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

// The identity check against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("the knowledge search by words: kesherd's answers equal the app's", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const data = await mkdtemp(join(tmpdir(), "kesherd-knowledge-"));
  const docs = join(data, "docs");
  await mkdir(docs);
  // Hebrew prefixes, a final sigma, letters outside the BMP, a long passage that is cut, and equal scores.
  const parts = ["game", "Games", "game-loop", "'game'", "משחק", "והמשחק", "בית", "הבית", "ΟΔΟΣ", "𝒳game", "𠮷野", "😀", "level 3", "the", ".", "\n\n"];
  let seed = 7;
  const next = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
  for (let f = 0; f < 12; f++) {
    let text = "";
    for (let n = 30 + next(600); n > 0; n--) text += parts[next(parts.length)]! + (next(6) ? " " : "");
    await writeFile(join(docs, `f${f}.txt`), text);
  }
  await writeFile(join(docs, "twin-a.txt"), "the same words about a zebra");
  await writeFile(join(docs, "twin-b.txt"), "the same words about a zebra");
  const dir = join(data, "knowledge");
  const app = new Knowledge(dir);
  const base = await app.save({ name: "Notes", folders: [docs] });
  await app.reindex(base.id);

  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(data)) }, stdio: "ignore" });
  let asked = 0;
  let answered = 0;
  const counted: typeof fetch = async (input, init) => {
    const r = await fetch(input, init);
    if (String(input).includes("/store/knowledge-search")) {
      asked++;
      if (r.status === 200) answered++;
    }
    return r;
  };
  const kesherd = new Knowledge(dir, undefined, {}, { reindexOnLoad: false, kesherd: () => ({ enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN }, fetch: counted }) });
  t.after(async () => {
    await stopChild(child);
    app.close();
    kesherd.close();
    await rm(data, { recursive: true, force: true }).catch(() => undefined);
  });
  for (let i = 0; i < 100; i++) {
    if (await fetch(`http://127.0.0.1:${port}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false)) break;
    await new Promise((done) => setTimeout(done, 100));
  }

  const queries = [...parts, "game loop", "the game", "והמשחק בית", "οδοσ οδος", "  Level 3 ", "zebra", "nothing-here"];
  let asks = 0;
  for (const query of queries) {
    for (const k of [1, 8, 50]) {
      const want = await app.search(query, undefined, k);
      // A query with no words is answered without either search.
      if (/[\p{L}\p{N}][\p{L}\p{N}'_-]/u.test(query)) asks++;
      assert.deepEqual(await kesherd.search(query, undefined, k), want.map((h) => ({ ...h, text: utf8(h.text) })), `${JSON.stringify(query)} ${k}`);
    }
  }
  assert.equal(asked, asks);
  assert.equal(answered, asks, "kesherd answered every search itself");
});
