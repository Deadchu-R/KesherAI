/** The identity check of the journal's meetings and open actions read by kesherd (K52). */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Fastify from "fastify";
import { Journal } from "./journal.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { journalRoutes } from "./routes/journal.js";
import { kesherdData, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";
/** Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). */
const skip = !process.env.KESHERD_BIN;

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

test("journal meetings and open actions: kesherd's answers equal the app's", { skip }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "kesherd-journal "));
  const port = await freePort();
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir, [])) }, stdio: "ignore" });
  const app = Fastify();
  t.after(async () => {
    await stopChild(child);
    await app.close();
    await rm(dir, { recursive: true, force: true });
  });
  const options: KesherdPortOptions = { enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } };
  const ask = (url: string) => askKesherdRoute(url, dir, options);
  for (let i = 0; i < 100 && (await ask("/api/journal/actions")) === undefined; i++) await new Promise((r) => setTimeout(r, 50));
  await journalRoutes(app, { paths: { root: dir }, config: {}, journal: new Journal(join(dir, "journal")) } as never);
  const same = async (...urls: string[]) => {
    for (const url of urls) {
      const here = await app.inject({ url });
      assert.equal(here.statusCode, 200, `${url}: ${here.body}`);
      assert.equal(await ask(url), here.body, url);
    }
  };
  const day = "2026-12-01";
  const urls = ["/api/journal/actions", `/api/journal/meetings/${day}`];
  await same(...urls);

  const journal = join(dir, "journal");
  const meetings = join(journal, day, "meetings");
  await mkdir(meetings, { recursive: true });
  const id = (c: string) => `${c.repeat(8)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(4)}-${c.repeat(12)}`;
  const meet = (c: string, t0: number) => writeFile(join(meetings, `${id(c)}.json`), JSON.stringify({ id: id(c), title: `פגישה ${c} 🎤`, t0, segments: [{ t: t0 + 1, text: "a\n\"b\"" }] }, null, 2));
  await meet("b", 20);
  await meet("a", 20);
  await meet("c", 10);
  await writeFile(join(meetings, "notes.txt"), "x");
  await writeFile(join(journal, day, "insights.json"), JSON.stringify({ observations: [], actions: [{ id: "1", text: "לשלוח", t: 5, state: "open", day: "old" }, { id: "2", text: "done", t: 9, state: "done" }, { id: "3", text: "later", t: 7, state: "open", who: "me" }], summarizedTo: 0 }));
  await mkdir(join(journal, "2026-12-02"));
  await writeFile(join(journal, "2026-12-02", "insights.json"), JSON.stringify({ observations: [], actions: [{ id: "4", text: "tie", t: 7, state: "open" }], summarizedTo: 0 }));
  await writeFile(join(journal, "2026-12-03"), "a file, not a day");
  await same(...urls);

  // Left to the app: a day that is not one, and a file it would skip over.
  assert.equal(await ask("/api/journal/meetings/yesterday"), undefined);
  await writeFile(join(meetings, `${id("d")}.json`), "{broken");
  await writeFile(join(journal, day, "insights.json"), "{broken");
  for (const url of urls) assert.equal(await ask(url), undefined, url);
});
