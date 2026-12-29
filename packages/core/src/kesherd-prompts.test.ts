import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, utimes, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { Prompts } from "./prompts.js";
import { withFileLock } from "./store-lock.js";
import { kesherdData, kesherdChild, removeAfterKesherd, stopChild } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** A free loopback port. */
async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as { port: number };
  server.close();
  return port;
}

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd prompts "));
  t.after(() => removeAfterKesherd(dir));
  return { dir, file: join(dir, "prompts.json") };
}

const options = (port: number, more: Partial<KesherdPortOptions> = {}): (() => KesherdPortOptions) => () => ({ enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN }, ...more });
const save = (p: Prompts, command: string, id?: string) => p.save({ command, text: `text ${command}`, ...(id ? { id } : {}) });
const commands = async (p: Prompts) => (await p.list()).map((x) => x.command);
const names = Array.from({ length: 30 }, (_, i) => `c${String(i).padStart(2, "0")}`);

test("saved prompts: saves at once all stay, and no lock or temporary file is left", async (t) => {
  const { dir, file } = await folder(t);
  const prompts = new Prompts(file);
  await Promise.all(names.map((n) => save(prompts, n)));
  assert.deepEqual(await commands(new Prompts(file)), names);
  assert.deepEqual(await readdir(dir), ["prompts.json"]);
});

test("saved prompts: a damaged file is kept aside before it is written over", async (t) => {
  const { dir, file } = await folder(t);
  await writeFile(file, '[{"id":"a",');
  const prompts = new Prompts(file);
  assert.deepEqual(await prompts.list(), []);
  await save(prompts, "new");
  const aside = (await readdir(dir)).find((n) => n.startsWith("prompts.json.damaged-"))!;
  assert.equal(await readFile(join(dir, aside), "utf8"), '[{"id":"a",');
  assert.deepEqual(await commands(prompts), ["new"]);
});

test("a lock left by a crash is removed when old; a fresh one is respected", async (t) => {
  const { file } = await folder(t);
  await writeFile(`${file}.lock`, "");
  await assert.rejects(withFileLock(file, async () => 1, { waitMs: 50 }), /still running/);
  const old = new Date(Date.now() - 60_000);
  await utimes(`${file}.lock`, old, old);
  assert.equal(await withFileLock(file, async () => 1, { waitMs: 50 }), 1);
});

test("saved prompts: kesherd on but not running, the app reads and writes", async (t) => {
  const { file } = await folder(t);
  const prompts = new Prompts(file, options(await freePort()));
  await Promise.all(names.map((n) => save(prompts, n)));
  const first = (await prompts.list())[0]!;
  await prompts.remove(first.id);
  assert.deepEqual(await commands(prompts), names.slice(1));
});

test("saved prompts: the app writes only when kesherd surely did not", async (t) => {
  const { file } = await folder(t);
  await save(new Prompts(file), "kept");
  const before = await readFile(file, "utf8");
  const answering = (f: typeof fetch) => new Prompts(file, options(1, { fetch: f }));

  // No answer (a timeout, a cut connection): kesherd may still write, so the app does not.
  const silent = answering(async () => {
    throw new TypeError("fetch failed", { cause: { code: "ECONNRESET" } });
  });
  await assert.rejects(save(silent, "other"), /not known/);
  await assert.rejects(silent.remove("x"), /not known/);
  assert.equal(await readFile(file, "utf8"), before);
  assert.deepEqual(await commands(silent), ["kept"], "a read falls back");

  await assert.rejects(save(answering(async () => new Response('{"error":"taken"}', { status: 409 })), "other"), /already exists/);
  assert.equal(await readFile(file, "utf8"), before);

  // Declined, or an older kesherd without the route: nothing was written.
  for (const status of [503, 404]) await save(answering(async () => new Response("{}", { status })), `after${status}`);
  assert.deepEqual(await commands(new Prompts(file)), ["after404", "after503", "kept"]);

  const off = new Prompts(file, () => ({ enabled: false, target: { url: "http://127.0.0.1:1", token: TOKEN }, fetch: () => assert.fail("off asks nothing") }));
  await save(off, "off");
});

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("saved prompts: kesherd and the app write one file at once and lose nothing", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const { dir, file } = await folder(t);
  const port = await freePort();
  const child = kesherdChild(spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" }));
  t.after(() => stopChild(child));
  let asked = 0;
  const counted: typeof fetch = async (url, init) => {
    const r = await fetch(url, init);
    if (r.status === 200) asked++;
    return r;
  };
  const through = new Prompts(file, options(port, { fetch: counted }));
  for (let i = 0; i < 100 && asked === 0; i++) {
    await through.list();
    await new Promise((r) => setTimeout(r, 50));
  }
  const alone = new Prompts(file);
  asked = 0;
  await Promise.all(names.map((n, i) => save(i % 2 ? through : alone, n)));
  assert.equal(asked, 15, "kesherd did its half");
  assert.deepEqual(await commands(through), names);
  assert.deepEqual(await commands(alone), names);

  // The same rules on both sides.
  const [a, b] = await through.list();
  await assert.rejects(save(through, b!.command, a!.id), /already exists/);
  const hebrew = await through.save({ id: a!.id, command: "/תרגום Now", text: "  שלום 😀  " });
  assert.deepEqual([hebrew.id, hebrew.command, hebrew.text], [a!.id, "תרגום-now", "שלום 😀"]);
  await through.remove(b!.id);
  assert.deepEqual(await alone.list(), await through.list());
  assert.equal((await alone.list()).length, 29);
  assert.deepEqual((await readdir(dir)).sort(), ["kesherd", "prompts.json"]); // "kesherd" is its own folder

  // kesherd stops: the app carries on.
  child.kill();
  await new Promise((done) => child.once("exit", done));
  await save(through, "after");
  assert.equal((await alone.list()).length, 30);
});
