import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { Ideas, type IdeasDeps } from "./ideas.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { kesherdKeeps, kesherdStoresChanged, startKesherdStores } from "./kesherd-stores.js";
import { OwnedFile } from "./owned-file.js";
import { Prompts } from "./prompts.js";
import { kesherdData } from "./test-utils.js";

const TOKEN = "test-token-0123456789";

/** A made-up kesherd: it owns what `owns` says and declines every store write (503). */
async function fakeKesherd(t: TestContext, owns: () => string[]) {
  const asked: string[] = [];
  const sent: string[] = [];
  const state = { accept: false };
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      asked.push(`${req.method} ${req.url}`);
      const say = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
      if (req.url === "/store/owners") return say(200, { stores: ["sd-sheets", "sd-prompts", "sd-docs", "sd-ideas"].map((id) => ({ id, owner: owns().includes(id) ? "kesherd" : "app", held: owns().includes(id) })) });
      if (req.method === "GET") return say(200, req.url === "/store/prompts" ? { items: [] } : { text: null });
      sent.push(body);
      return state.accept ? say(200, { ok: true }) : say(503, {});
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const options = (): KesherdPortOptions => ({ enabled: true, target: { url, token: TOKEN } });
  return { asked, sent, state, options };
}

async function folder(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "kesherd stores "));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const sheet = (dir: string, kesherd?: () => KesherdPortOptions) => new OwnedFile(join(dir, "sheets", "a.json"), "sheet/a", kesherd, dir, 0o600, true);
const write = (file: OwnedFile, text: string) => file.update(() => ({ text, result: undefined }));

test("stores kesherd owns: with the settings as they are nothing is asked and the app writes", async (t) => {
  const dir = await folder(t);
  const k = await fakeKesherd(t, () => []);
  for (const settings of [{}, { enabled: true }, { enabled: false, owners: { "sd-sheets": "kesherd" } }, { enabled: true, owners: { "sd-sheets": "app", "sd-docs": "kesherd" } }]) {
    await startKesherdStores({ settings: () => settings, kesherd: k.options, dataDir: dir });
    await kesherdStoresChanged(dir);
    assert.equal(await kesherdKeeps(dir, "sheet/a"), false);
  }
  assert.deepEqual(k.asked, []);
  await write(sheet(dir), "{}");
  assert.equal(await readFile(join(dir, "sheets", "a.json"), "utf8"), "{}");
});

test("stores kesherd owns: the app never writes them, and only them", async (t) => {
  const dir = await folder(t);
  const k = await fakeKesherd(t, () => ["sd-sheets", "sd-prompts"]);
  const started = startKesherdStores({ settings: () => ({ enabled: true, owners: { "sd-sheets": "kesherd", "sd-prompts": "kesherd" } }), kesherd: k.options, dataDir: dir });
  // A write made before kesherd answered waits for the answer.
  await assert.rejects(write(sheet(dir, k.options), "{}"), /nothing was saved/);
  await started;
  await assert.rejects(write(sheet(dir), "{}"), /nothing was saved/);
  await assert.rejects(sheet(dir, k.options).remove(), /nothing was saved/);
  const prompts = new Prompts(join(dir, "prompts.json"), k.options);
  await assert.rejects(prompts.save({ command: "a", text: "b" }), /nothing was saved/);
  await assert.rejects(prompts.remove("a"), /nothing was saved/);
  // The folder is made (kesherd locks beside the file) and stays empty; no file of an owned store is written.
  assert.deepEqual(await readdir(dir, { recursive: true }), ["sheets"]);
  // A store that is not owned is the app's.
  await write(new OwnedFile(join(dir, "decks", "a.json"), "deck/a", undefined, dir), "{}");
  assert.equal(await readFile(join(dir, "decks", "a.json"), "utf8"), "{}");
});

test("stores kesherd owns: a big text and U+FFFD go to kesherd, not to the app", async (t) => {
  const dir = await folder(t);
  const k = await fakeKesherd(t, () => ["sd-sheets"]);
  k.state.accept = true;
  await startKesherdStores({ settings: () => ({ enabled: true, owners: { "sd-sheets": "kesherd" } }), kesherd: k.options, dataDir: dir });
  const text = JSON.stringify({ big: "a".repeat(2_000_000), odd: "\uFFFD" });
  await write(sheet(dir, k.options), text);
  const sent = (JSON.parse(k.sent[0]!) as { text: string }).text;
  assert.ok(!sent.includes("\uFFFD"));
  assert.deepEqual(JSON.parse(sent), JSON.parse(text));
  assert.deepEqual(await readdir(join(dir, "sheets")), []);
});

test("stores kesherd owns: a switch turned off is told to kesherd, then the app writes", async (t) => {
  const dir = await folder(t);
  let owners: Record<string, string> = { "sd-sheets": "kesherd" };
  const k = await fakeKesherd(t, () => Object.keys(owners));
  await startKesherdStores({ settings: () => ({ enabled: true, owners }), kesherd: k.options, dataDir: dir });
  await kesherdStoresChanged(dir);
  assert.deepEqual(k.asked, ["POST /store/owners"]);
  owners = {};
  await write(sheet(dir), "{}");
  assert.deepEqual(k.asked, ["POST /store/owners", "GET /store/owners"]);
  // Turned on again mid-run: it counts from the next start.
  owners = { "sd-sheets": "kesherd" };
  assert.equal(await kesherdKeeps(dir, "sheet/a"), false);
});

test("stores kesherd owns: a kesherd that does not answer at start leaves them with the app", async (t) => {
  const dir = await folder(t);
  await mkdir(join(dir, "sheets"));
  await writeFile(join(dir, "sheets", "a.json"), "{}");
  const gone = (): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN } });
  await startKesherdStores({ settings: () => ({ enabled: true, owners: { "sd-sheets": "kesherd" } }), kesherd: gone, dataDir: dir, waitMs: 1 });
  await write(sheet(dir, gone), '{"a":1}');
  assert.equal(await readFile(join(dir, "sheets", "a.json"), "utf8"), '{"a":1}');
});

test("stores kesherd owns: a recording that is not kept stays until its transcript is saved", async (t) => {
  const dir = await folder(t);
  const k = await fakeKesherd(t, () => ["sd-ideas"]);
  await startKesherdStores({ settings: () => ({ enabled: true, owners: { "sd-ideas": "kesherd" } }), kesherd: k.options, dataDir: dir });
  const gone = (): KesherdPortOptions => ({ enabled: true, target: { url: "http://127.0.0.1:1", token: TOKEN } });
  const file = join(dir, "audio.webm");
  await mkdir(join(dir, "ideas"));
  await writeFile(join(dir, "ideas", "a.json"), JSON.stringify({ id: "a", t: 1, seconds: 1, status: "transcribing", ideas: [] }));
  const ideas = new Ideas(join(dir, "ideas"), { transcribe: async () => "words that were said" } as unknown as IdeasDeps);
  // kesherd declines the write, then it is not there at all.
  for (const kesherd of [k.options, gone]) {
    await writeFile(file, "sound");
    ideas.useKesherd(kesherd);
    await assert.rejects(ideas.process("a", file), /nothing was saved/);
    assert.equal(await readFile(file, "utf8"), "sound");
  }
});

// Against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it).
test("stores kesherd owns: kesherd takes them and writes them, the first file of a store and a big one too", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const dir = await folder(t);
  const probe = createServer();
  await new Promise<void>((done) => probe.listen(0, "127.0.0.1", done));
  const { port } = probe.address() as { port: number };
  probe.close();
  await writeFile(join(dir, "config.json"), JSON.stringify({ kesherd: { enabled: true, owners: { "sd-sheets": "kesherd" } } }));
  const child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env: { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dir)) }, stdio: "ignore" });
  t.after(() => void child.kill());
  const options = (): KesherdPortOptions => ({ enabled: true, target: { url: `http://127.0.0.1:${port}`, token: TOKEN } });
  await startKesherdStores({ settings: () => ({ enabled: true, owners: { "sd-sheets": "kesherd" } }), kesherd: options, dataDir: dir, waitMs: 1000 });
  assert.equal(await kesherdKeeps(dir, "sheet/a"), true);
  const text = JSON.stringify({ big: "a".repeat(2_000_000) });
  await write(sheet(dir, options), text);
  assert.equal(await sheet(dir, options).read(), text);
  await sheet(dir, options).remove();
  assert.deepEqual(await readdir(join(dir, "sheets")), []);
});
