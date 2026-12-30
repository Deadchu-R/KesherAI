/**
 * The main toggle against a built kesherd (KESHERD_BIN=<path to the program>; skipped without it): chats, settings,
 * tasks and stores made on one side are there, and can be changed, after switching on, off and across app restarts.
 * With `kesherd.sessions` off and on, and switched by the card's own switch. Each group of the move adds its stores here before it is marked ready.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import type { ProviderFactory } from "@kesher/providers";
import type { Conversation } from "@kesher/shared";
import { createKesherServer } from "./server.js";
import { rmRetry } from "./test-util.js";
import { kesherdData } from "./test-utils.js";

process.env.KESHER_CHECKPOINTS_MIN_FREE_GB = "0";

const TOKEN = "test-token-0123456789";

const factory: ProviderFactory = {
  type: "scripted",
  displayName: "Scripted",
  categories: ["chat"],
  create: (config) => ({
    id: config.id,
    name: "Scripted",
    location: "local",
    capabilities: { chat: true, tools: true },
    checkHealth: async () => true,
    listModels: async () => [{ id: `${config.id}/m`, providerId: config.id, providerModelId: "m", name: "m", category: "chat", location: "local" }],
    chatWithTools: async (_req, _signal, onText) => {
      onText?.("answer שלום 😀");
      return { text: "answer שלום 😀", toolCalls: [] };
    },
  }),
};

async function until(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
  const end = Date.now() + 30_000;
  while (!(await check())) {
    assert.ok(Date.now() < end, `timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address() as { port: number };
      s.close(() => resolve(port));
    });
  });
}

/** An app with the toggle off, and a kesherd that runs only while the toggle is on, as in the desktop app. */
async function app(t: TestContext, sessions: boolean) {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-toggle-"));
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ kesherd: { enabled: false, sessions } }));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dataDir)) };
  let child: ReturnType<typeof spawn> | undefined;
  const stop = async () => {
    const c = child;
    child = undefined;
    if (!c || c.exitCode !== null) return;
    const gone = new Promise((done) => c.once("exit", done));
    c.kill("SIGKILL");
    await gone;
  };
  const run = async () => {
    if (child) return;
    child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env, stdio: "ignore" });
    await until(() => fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false), "kesherd to start");
  };
  /** The changes kesherd answered 200. */
  const wrote: string[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const r = await real(input, init);
    if (String(input).startsWith(url) && r.status === 200 && (init?.method ?? "GET") !== "GET") wrote.push(`${init?.method} ${new URL(String(input)).pathname}`);
    return r;
  };
  const link = { target: async () => ({ url, token: TOKEN }), stop: () => void stop() };
  const start = async () => {
    const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [], kesherd: link });
    server.services.registry.registerFactory(factory);
    await server.app.inject({ method: "POST", url: "/api/providers", payload: { id: "fake", type: "scripted" } });
    return server;
  };
  let server = await start();
  t.after(async () => {
    globalThis.fetch = real;
    await server.close();
    await stop();
    await rmRetry(dataDir);
  });
  const call = async (method: "GET" | "POST" | "PUT", path: string, payload?: Record<string, unknown>) => {
    const r = await server.app.inject({ method, url: path, ...(payload ? { payload } : {}) });
    assert.ok(r.statusCode < 300, `${method} ${path}: ${r.statusCode} ${r.body}`);
    return r.json() as Record<string, unknown>;
  };
  const restart = async () => {
    await server.close();
    server = await start();
  };
  /** The toggle, as the settings card flips it. */
  const toggle = async (enabled: boolean) => {
    if (enabled) await run();
    await call("PUT", "/api/kesherd", { enabled });
    if (!enabled) await stop();
  };
  const saved = async (id: string) => {
    const bytes = await readFile(join(dataDir, "library", "conversations", `${id}.json`));
    return JSON.parse((bytes[0] === 0x1f ? gunzipSync(bytes) : bytes).toString("utf8")) as Conversation;
  };
  const say = async (id: string, text: string) => {
    await server.services.conversations.send(id, text);
    await until(async () => {
      const events = await saved(id).then((c) => c.events, () => []);
      const at = events.findIndex((e) => e.type === "user" && e.text === text);
      return at >= 0 && events.slice(at).some((e) => e.type === "assistant") && !server.services.conversations.activity()[id];
    }, `an answer to "${text}" in the file`);
  };
  const signal = (name: "SIGSTOP" | "SIGCONT") => child?.kill(name);
  return { dataDir, call, restart, toggle, say, saved, run, stop, signal, wrote, get server() { return server; } };
}

for (const sessions of [false, true]) {
  test(`switching the engine on and off loses no chats, settings, tasks or stores (chat storage ${sessions ? "on" : "off"})`, { skip: !process.env.KESHERD_BIN }, async (t) => {
    const a = await app(t, sessions);
    await a.call("PUT", "/api/settings", { activeModels: { chat: "fake/m" } });
    const chat = String((await a.call("POST", "/api/conversations", { kind: "chat" })).id);
    const doc = String((await a.call("POST", "/api/docs", { title: "Doc", body: "made" })).id);
    const deck = String((await a.call("POST", "/api/decks", { title: "Deck" })).id);
    const canvas = String((await a.call("POST", "/api/canvases", { title: "Canvas" })).id);
    const texts: string[] = [];
    const tasks: string[] = [];

    /** Changes everything on the side that is running, and checks that all the earlier changes are still read. */
    const step = async (name: string) => {
      texts.push(name);
      tasks.push(`task ${name}`);
      await a.say(chat, name);
      await a.call("POST", "/api/task-inbox/tasks", { title: `task ${name}`, goal: "nothing" });
      // Each save names the revision it read, as the pages do.
      const rev = async (path: string) => (await a.call("GET", path)).rev as number;
      await a.call("PUT", `/api/docs/${doc}`, { body: texts.join("\n"), rev: await rev(`/api/docs/${doc}`) });
      await a.call("PUT", `/api/decks/${deck}`, { title: name, slides: (await a.call("GET", `/api/decks/${deck}`)).slides, rev: await rev(`/api/decks/${deck}`) });
      await a.call("PUT", `/api/canvases/${canvas}`, { title: name });
      await a.call("POST", "/api/memory/facts", { topic: "switch", text: `fact ${name}` });
      await check(name);
    };
    const check = async (last: string) => {
      const said = (await a.saved(chat)).events.flatMap((e) => (e.type === "user" ? [e.text] : []));
      assert.deepEqual(said, texts, `the chat after ${last}`);
      const open = await a.call("GET", `/api/conversations/${chat}`);
      for (const text of texts) assert.ok(JSON.stringify(open).includes(text), `the open chat shows "${text}" after ${last}`);
      assert.equal((await a.call("GET", `/api/docs/${doc}`)).body, texts.join("\n"), `the document after ${last}`);
      assert.equal((await a.call("GET", `/api/decks/${deck}`)).title, last);
      assert.equal((await a.call("GET", `/api/canvases/${canvas}`)).title, last);
      const inbox = JSON.stringify(await a.call("GET", "/api/task-inbox?full=1"));
      const memory = JSON.stringify(await a.call("GET", "/api/memory"));
      for (const task of tasks) assert.ok(inbox.includes(task), `${task} after ${last}`);
      for (const text of texts) assert.ok(memory.includes(`fact ${text}`), `fact ${text} after ${last}`);
      const config = JSON.parse(await readFile(join(a.dataDir, "config.json"), "utf8")) as { kesherd: { sessions?: boolean }; activeModels?: { chat?: string } };
      assert.equal(config.activeModels?.chat, "fake/m", `the settings after ${last}`);
      assert.equal(config.kesherd.sessions, sessions, `kesherd.sessions after ${last}`);
    };

    await step("old at first");
    assert.deepEqual(a.wrote, [], "kesherd is not asked to write while the toggle is off");
    await a.toggle(true);
    await step("new, without a restart");
    await a.restart();
    await check("new, without a restart");
    await step("new, after a restart");
    assert.ok(a.wrote.length > 0, "kesherd wrote something while on");
    await a.toggle(false);
    await step("old again, without a restart");
    await a.restart();
    await check("old again, without a restart");
    await step("old, after a restart");
    await a.toggle(true);
    await a.restart();
    await check("old, after a restart");
    await step("new once more");
  });
}

test("the settings file's switch: kesherd writes it, a silent one is reported, and back on the app nothing is lost", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const a = await app(t, false);
  const stored = async () => JSON.parse(await readFile(join(a.dataDir, "config.json"), "utf8")) as { kesherd: { owners?: Record<string, string> }; chat?: unknown; activeModels?: { chat?: string } };
  const holder = async () => {
    const newest = (await readdir(a.dataDir)).flatMap((n) => /^config\.json\.engine\.(\d+)$/.exec(n)?.[1] ?? []).map(Number).sort((x, y) => x - y).at(-1);
    return newest === undefined ? undefined : (JSON.parse(await readFile(join(a.dataDir, `config.json.engine.${newest}`), "utf8")) as { owner: string }).owner;
  };
  const card = async () => (await a.call("GET", "/api/rust-groups")) as { settingsFile?: string };
  const model = (m: string) => a.call("PUT", "/api/settings", { activeModels: { chat: m } });
  const has = async (m: string) => {
    assert.equal((await stored()).activeModels?.chat, m);
    assert.equal(a.server.services.config.activeModels.chat, m);
  };

  await a.toggle(true);
  await model("fake/before");
  assert.equal(await holder(), undefined, "not chosen: no owner record");
  // The card does not offer the group yet (not ready): the setting is made as config.json would hold it.
  a.server.services.config.kesherd.owners = { settings: "kesherd" };
  await a.server.services.saveConfig();
  await a.restart();
  await model("fake/new");
  assert.equal(await holder(), "kesherd");
  assert.equal((await card()).settingsFile, undefined);
  await has("fake/new");
  await a.restart();
  await has("fake/new");

  // A kesherd that is gone: the app takes the file over, and the card says so.
  await a.stop();
  await model("fake/gone");
  assert.equal((await card()).settingsFile, "app");
  await has("fake/gone");
  await a.run();
  await model("fake/again");
  assert.equal((await card()).settingsFile, undefined);
  assert.equal(await holder(), "kesherd");

  // One that lives and does not answer (no such signal on Windows): nothing is written, and the card says so.
  if (process.platform !== "win32") {
    a.signal("SIGSTOP");
    try {
      await assert.rejects(a.server.services.saveConfig(), /holds the settings file/);
      assert.equal((await card()).settingsFile, "blocked");
      await has("fake/again");
    } finally {
      a.signal("SIGCONT");
    }
  }

  // Back to the app by the card's own switch.
  await a.call("PUT", "/api/rust-groups/settings", { owner: "app" });
  await a.restart();
  await model("fake/back");
  await has("fake/back");
  assert.equal(await holder(), "app");
  assert.equal((await card()).settingsFile, undefined);
  assert.equal((await stored()).kesherd.owners?.["settings"], "app");
});

/** What the card's chat storage switch sends. */
const chatStorage = (a: Awaited<ReturnType<typeof app>>, on: boolean) => a.call("PUT", "/api/rust-groups/chats", { owner: on ? "kesherd" : "app" });

const userTexts = async (a: Awaited<ReturnType<typeof app>>, id: string) => (await a.saved(id)).events.flatMap((e) => (e.type === "user" ? [e.text] : []));

test("the chat storage switch: off, on and off again loses nothing, and each side reads the other's chats", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const a = await app(t, false);
  await a.call("PUT", "/api/settings", { activeModels: { chat: "fake/m" } });
  const create = async () => String((await a.call("POST", "/api/conversations", { kind: "chat" })).id);
  const before = await create();
  await a.say(before, "old at first");

  await a.toggle(true);
  await chatStorage(a, true);
  // Only at the next start: this run keeps its chats.
  await a.say(before, "switched, not restarted");
  assert.equal(a.server.services.library.isHeld(before), false);
  await a.restart();
  await a.say(before, "on the new engine");
  assert.equal(a.server.services.library.isHeld(before), true, "kesherd holds the chat");
  const during = await create();
  await a.say(during, "made on the new engine");

  await chatStorage(a, false);
  await a.restart();
  await a.say(before, "old again");
  await a.say(during, "continued on the old engine");
  assert.equal(a.server.services.library.isHeld(before), false);

  await chatStorage(a, true);
  await a.restart();
  await a.say(before, "new once more");
  assert.deepEqual(await userTexts(a, before), ["old at first", "switched, not restarted", "on the new engine", "old again", "new once more"]);
  assert.deepEqual(await userTexts(a, during), ["made on the new engine", "continued on the old engine"]);
  assert.ok(JSON.stringify(await a.call("GET", `/api/conversations/${during}`)).includes("continued on the old engine"));
});

test("chat storage on and no kesherd: the app keeps the chats", async (t) => {
  const a = await app(t, false);
  await a.call("PUT", "/api/settings", { activeModels: { chat: "fake/m" } });
  const id = String((await a.call("POST", "/api/conversations", { kind: "chat" })).id);
  await a.say(id, "before");
  // Nothing runs at the address: the program is missing.
  await a.call("PUT", "/api/kesherd", { enabled: true });
  await chatStorage(a, true);
  await a.restart();
  await a.say(id, "without kesherd");
  assert.equal(a.server.services.library.isHeld(id), false);
  assert.deepEqual(await userTexts(a, id), ["before", "without kesherd"]);
});
