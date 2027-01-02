/**
 * The main toggle against a built kesherd (KESHERD_BIN=<path to the program>; skipped without it): chats, settings,
 * tasks and stores made on one side are there, and can be changed, after switching on, off and across app restarts.
 * With `kesherd.sessions` off and on, and switched by the card's own switches (chat storage, the data stores). Each group of the move adds its stores here before it is marked ready.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import type { ProviderFactory } from "@kesher/providers";
import { parseDesignSubmission, type Conversation } from "@kesher/shared";
import { kesherdKeeps } from "./kesherd-stores.js";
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
    chatWithTools: async (req, _signal, onText) => {
      // "write <name>" asks for a file, which needs an approval in a chat that asks.
      const last = req.messages.at(-1)!;
      const file = last.role === "user" ? /write (\w+)/.exec(last.content)?.[1] : undefined;
      if (file && req.tools.some((x) => x.name === "write_file")) return { text: "", toolCalls: [{ id: `w-${file}`, name: "write_file", arguments: { path: `${file}.txt`, content: file } }] };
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
async function app(t: TestContext, sessions: boolean, o: { roots?: string[]; taskEngine?: boolean; turnsReady?: boolean } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-toggle-"));
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ kesherd: { enabled: false, sessions } }));
  const port = await freePort();
  const url = `http://127.0.0.1:${port}`;
  const env = { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dataDir, o.roots)) };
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
    child = spawn(process.env.KESHERD_BIN!, ["--port", String(port), ...(o.taskEngine ? ["--task-engine"] : [])], { env, stdio: "ignore" });
    await until(() => fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false), "kesherd to start");
  };
  /** The changes kesherd answered 200. */
  const wrote: string[] = [];
  const real = globalThis.fetch;
  /** On: kesherd's store writes are declined, as by a kesherd that cannot make them. */
  const refuse = { on: false };
  globalThis.fetch = async (input, init) => {
    const path = String(input).startsWith(`${url}/store/`) ? new URL(String(input)).pathname : "";
    if (refuse.on && path && path !== "/store/owners" && (init?.method ?? "GET") !== "GET") return new Response("{}", { status: 503 });
    const r = await real(input, init);
    if (String(input).startsWith(url) && r.status === 200 && (init?.method ?? "GET") !== "GET") wrote.push(`${init?.method} ${new URL(String(input)).pathname}`);
    return r;
  };
  const link = { target: async () => ({ url, token: TOKEN }), stop: () => void stop() };
  const start = async () => {
    const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [], kesherd: link, ...(o.turnsReady ? { turnsReady: true } : {}) });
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
  return { dataDir, url, call, restart, toggle, say, saved, run, stop, signal, wrote, refuse, get server() { return server; } };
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
  await a.call("PUT", "/api/rust-groups/settings", { owner: "kesherd" });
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

  // The main toggle off, on and off again with no restart: no change is lost, and no save is reported as gone wrong.
  for (const [on, m] of [[false, "fake/off"], [true, "fake/on"], [false, "fake/off-again"], [true, "fake/on-again"]] as const) {
    await a.toggle(on);
    assert.equal((await card()).settingsFile, undefined, `the toggle ${on ? "on" : "off"}`);
    await model(m);
    assert.equal(await holder(), on ? "kesherd" : "app", m);
    assert.equal((await card()).settingsFile, undefined, m);
    await has(m);
  }
  await model("fake/again");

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

/** A git project with one commit, for the task inbox. */
async function project(t: TestContext): Promise<string> {
  const repo = await mkdtemp(join(tmpdir(), "kesher-toggle-project-"));
  t.after(() => rmRetry(repo));
  const git = (...args: string[]) => promisify(execFile)("git", ["-c", "user.name=test", "-c", "user.email=test@example.invalid", "-c", "commit.gpgsign=false", ...args], { cwd: repo });
  await git("init", "-q", "-b", "main");
  await writeFile(join(repo, "README.md"), "made up\n");
  await git("add", "README.md");
  await git("commit", "-q", "-m", "made up");
  return repo;
}

type StoredTask = Record<string, unknown> & { id: string };

// The app takes the inbox back from a kesherd that lets go, and from one that is gone. Switching to kesherd a second time
// needs the app's process to end (it holds the lock for its life), which this one harness process cannot do.
for (const gone of [false, true]) test(`the task runner's switch and back (kesherd ${gone ? "gone" : "running"}): no task and no field lost`, { skip: !process.env.KESHERD_BIN, timeout: 240_000 }, async (t) => {
  const repo = await project(t);
  const a = await app(t, false, { roots: [repo], taskEngine: true });
  const file = join(a.dataDir, "task-inbox.json");
  const queue = async () => JSON.parse(await readFile(file, "utf8")) as Record<string, unknown> & { tasks: StoredTask[] };
  const listed = async () => ((await a.call("GET", "/api/task-inbox?full=1")).tasks as StoredTask[]).map((task) => `${task.id} ${String(task.status)} ${String(task.title)}`).sort();
  const add = async (title: string, more: Record<string, unknown> = {}) => String((await a.call("POST", "/api/task-inbox/tasks", { title, goal: `Build ${title}. שלום`, ...more })).id);
  /** Who the newest owner record names. */
  const holder = async () => {
    const newest = (await readdir(a.dataDir)).flatMap((n) => /^task-inbox\.json\.engine\.(\d+)$/.exec(n)?.[1] ?? []).map(Number).sort((x, y) => x - y).at(-1);
    // A record is replaced while it is looked at: then the next look reads it.
    return newest === undefined ? undefined : readFile(join(a.dataDir, `task-inbox.json.engine.${newest}`), "utf8").then((text) => (JSON.parse(text) as { owner: string }).owner, () => undefined);
  };
  /** Every task of `before` is in the file with every field it had, but for the ones changed on purpose. */
  const kept = async (before: Awaited<ReturnType<typeof queue>>, changed: Record<string, string[]> = {}) => {
    const now = await queue();
    for (const task of before.tasks) {
      const other = now.tasks.find((x) => x.id === task.id);
      assert.ok(other, `${task.id} is in the file`);
      for (const [key, value] of Object.entries(task)) if (!["updatedAt", ...(changed[task.id] ?? [])].includes(key)) assert.deepEqual(other[key], value, `${task.id}.${key}`);
    }
    for (const key of Object.keys(before)) assert.ok(key in now, `the file keeps ${key}`);
  };
  /** The switch as config.json holds it. */
  const choose = async () => {
    a.server.services.config.taskInbox.engine = "kesherd";
    await a.server.services.saveConfig();
    await a.restart();
    await until(async () => (await holder()) === "kesherd" && (await listed()).length > 0, "kesherd to take the inbox");
  };

  await a.toggle(true);
  // Nothing is started by itself: the machine of a test may have agents installed.
  Object.assign(a.server.services.config.taskInbox, { enabled: false, repo });
  await a.server.services.saveConfig();
  await a.restart();
  const first = await add("first", { executor: "antigravity" });
  const second = await add("second", { executor: "claude", priority: "high", acceptance: "It is there." });
  const third = await add("third", { executor: "local", check: "true" });
  await a.call("PUT", `/api/task-inbox/tasks/${first}/category`, { category: "models" });
  await a.call("PUT", `/api/task-inbox/tasks/${second}/only-this`, { on: true });
  await a.call("POST", `/api/task-inbox/tasks/${third}/skip`);
  const old = await queue();
  const oldList = await listed();
  assert.equal(oldList.length, 3);

  await choose();
  assert.deepEqual(await listed(), oldList);
  const fourth = await add("fourth", { executor: "antigravity" });
  await a.call("PUT", `/api/task-inbox/tasks/${second}/category`, { category: "study" });
  await kept(old, { [second]: ["category", "categoryGuessed"] });
  await a.restart();
  await until(async () => (await listed()).length === 4, "the four tasks after a restart");
  const during = await queue();
  const duringList = await listed();

  // Back by the card's own switch: the app waits until kesherd lets go, then reads what kesherd left.
  await a.call("PUT", "/api/rust-groups/tasks", { owner: "app" });
  if (gone) await a.stop();
  await a.restart();
  await until(async () => (await holder()) === "app", "the app to take the inbox back");
  await until(async () => (await listed()).length === 4, "the tasks on the app's runner");
  assert.deepEqual(await listed(), duringList);
  const fifth = await add("fifth", { executor: "local" });
  await kept(during);
  const after = await queue();
  assert.deepEqual(after.tasks.map((x) => x.id).sort(), [first, second, third, fourth, fifth].sort());
  assert.equal(new Set(after.tasks.map((x) => x.id)).size, 5, "no id is used twice");

});

// Off, on and off only, as for the task runner (above), which the work loops need: a second move needs a new process.
test("the unattended agents' switch off, on and off again: the routines, their fields and the loops' files are kept", { skip: !process.env.KESHERD_BIN, timeout: 420_000 }, async (t) => {
  const repo = await project(t);
  const a = await app(t, false, { roots: [repo], taskEngine: true });
  const file = join(a.dataDir, "routines.json");
  type Saved = Record<string, unknown> & { id: string; name: string };
  const stored = async () => JSON.parse(await readFile(file, "utf8")) as Saved[];
  const listed = async () => ((await a.call("GET", "/api/routines")) as unknown as Saved[]).map((r) => r.name).sort();
  const routine = (name: string) => ({ name, enabled: false, schedule: { kind: "daily", time: "08:00" }, action: { type: "prompt", prompt: `Write ${name}. שלום` }, notify: false });
  const add = async (name: string) => String((await a.call("POST", "/api/routines", routine(name))).id);
  /** The changes of a routine that kesherd answered. */
  const inKesherd = () => a.wrote.filter((w) => w.includes("/api/routines") && !w.endsWith("/download"));

  await a.toggle(true);
  Object.assign(a.server.services.config.taskInbox, { enabled: false, repo });
  await a.server.services.saveConfig();
  await a.restart();
  const first = await add("first");
  const second = await add("second");
  // A field neither side knows, as a newer build would write it.
  await writeFile(file, JSON.stringify((await stored()).map((r) => (r.id === first ? { ...r, later: { kept: true } } : r))));
  await a.restart();
  await until(async () => (await listed()).includes("second"), "the app's routines");
  const old = await listed();
  assert.deepEqual(inKesherd(), [], "the app keeps the routines while the group is off");

  // As config.json would hold it: the card does not offer the task runner yet (not ready), which this group waits for.
  assert.equal((await a.server.app.inject({ method: "PUT", url: "/api/rust-groups/agents", payload: { owner: "kesherd" } })).statusCode, 409);
  a.server.services.config.taskInbox.engine = "kesherd";
  Object.assign(a.server.services.config.kesherd, { owners: { agents: "kesherd" } });
  await a.server.services.saveConfig();
  await a.restart();
  await until(() => a.wrote.includes("POST /api/work/release"), "the loops to be handed over");
  assert.deepEqual(await listed(), old);
  // The other handed-over routes answer too (`call` fails on an error).
  await a.call("GET", "/api/autonomy");
  await a.call("GET", "/api/lead-chat/morning");
  const third = await add("third");
  await a.call("POST", "/api/routines", { ...routine("second, changed"), id: second });
  assert.equal(inKesherd().length, 2, "kesherd made both changes");
  const during = await listed();
  assert.deepEqual((await stored()).find((r) => r.id === first)?.["later"], { kept: true });

  // The lead session and the resume card: a close writes the record and the note in kesherd, with the app's areas.
  await until(async () => (await a.server.app.inject({ method: "GET", url: "/api/resume" })).statusCode === 200, "kesherd's card");
  const item = { id: "download:made-up", source: "download", kind: "download" as const, title: "made-up file", at: new Date().toISOString(), auto: false, ref: "made-up" };
  a.server.services.resume!.add("download", { snapshot: () => [item], continue: async () => undefined, drop: async () => undefined });
  a.server.services.leadSession!.seen();
  await a.restart();
  const record = JSON.parse(await readFile(join(a.dataDir, "resume.json"), "utf8")) as { reason: string; items: Array<{ id: string }> };
  assert.deepEqual([record.reason, record.items.map((i) => i.id)], ["shutdown", [item.id]]);
  const note = join(a.dataDir, "lead-session.json");
  assert.equal((JSON.parse(await readFile(note, "utf8")) as { reason: string }).reason, "shutdown");
  assert.ok(a.wrote.includes("POST /api/work/resume") && a.wrote.includes("POST /api/work/lead/note"), "kesherd wrote both");
  assert.equal(a.server.services.leadSession!.looking(), false, "the app's own lead look is not started");
  // Continue and drop go through kesherd's card to the app's own area, which hears from the app who asked.
  const did: string[] = [];
  a.server.services.resume!.add("download", { alive: () => true, continue: async (i, c) => void did.push(`continue ${i.ref} ${c.local}`), drop: async (i) => void did.push(`drop ${i.ref}`) });
  await until(async () => (await a.server.app.inject({ method: "GET", url: "/api/resume" })).body.includes(item.id), "the item on kesherd's card");
  assert.equal((await a.server.app.inject({ method: "POST", url: `/api/resume/${encodeURIComponent(item.id)}`, payload: { action: "continue" } })).statusCode, 200);
  await a.server.services.resume!.push({ ...item, id: "download:pushed", ref: "pushed" });
  assert.equal((await a.server.app.inject({ method: "POST", url: "/api/resume/drop-waiting" })).json<{ dropped: number }>().dropped, 1);
  assert.deepEqual(did, ["continue made-up true", "drop pushed"]);
  await assert.rejects(a.server.services.resume!.area!({ op: "drop", name: "download", item }), /Nobody asked/);
  // The lead calls again after the start: kesherd's look (every minute) asks the app, says it is back and drops the note.
  a.server.services.leadSession!.seen();
  const end = Date.now() + 150_000;
  while (await readFile(note).then(() => true, () => false)) {
    assert.ok(Date.now() < end, "timed out: kesherd's look at the lead session");
    await new Promise((r) => setTimeout(r, 500));
  }
  assert.ok(JSON.stringify(await a.call("GET", "/api/resume")).includes('"items"'));

  // Back by the card's own switches, in the order of their dependency.
  await a.call("PUT", "/api/rust-groups/agents", { owner: "app" });
  await a.call("PUT", "/api/rust-groups/tasks", { owner: "app" });
  await a.restart();
  const handed = a.wrote.filter((w) => w.endsWith("/api/work/release")).length;
  assert.deepEqual(await listed(), during);
  await a.call("DELETE", `/api/routines/${third}`);
  const fourth = await add("fourth");
  assert.equal(inKesherd().length, 2, "the app writes the routines again");
  assert.equal(a.wrote.filter((w) => w.endsWith("/api/work/release")).length, handed, "nothing more is handed over");
  const after = await stored();
  for (const id of [first, second, fourth]) assert.ok(after.some((r) => r.id === id), `${id} is in the file`);
  assert.equal(after.find((r) => r.id === second)?.name, "second, changed");
  assert.ok(!after.some((r) => r.id === third));
  assert.deepEqual(after.find((r) => r.id === first)?.["later"], { kept: true });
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

/** The files of the stores the data switch moves, with their text. */
async function dataFiles(dataDir: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const name of await readdir(dataDir, { recursive: true })) {
    const path = name.replaceAll("\\", "/");
    if (path === "prompts.json" || /^(canvases|sheets|decks|pages|ideas)\/[^/]+\.json$/.test(path) || /^design-proposals\/[^/]+\/proposal\.json$/.test(path)) found[path] = await readFile(join(dataDir, name), "utf8");
  }
  return found;
}

test("the data switch: off, on and off again loses nothing, and the app writes none of the stores kesherd owns", { skip: !process.env.KESHERD_BIN, timeout: 240_000 }, async (t) => {
  const a = await app(t, false);
  await a.call("PUT", "/api/settings", { activeModels: { chat: "fake/m" } });
  const get = async (path: string) => JSON.stringify(await a.call("GET", path));
  const rev = async (path: string) => (await a.call("GET", path)).rev as number;
  const id = async (path: string, body: Record<string, unknown>) => String((await a.call("POST", path, body)).id);
  const owners = (on: boolean) => a.call("PUT", "/api/rust-groups/data", { owner: on ? "kesherd" : "app" });
  const prompt = await id("/api/prompts", { command: "switch", title: "Switch", text: "made" });
  const canvas = await id("/api/canvases", { title: "made" });
  const sheet = await id("/api/sheets", { title: "made" });
  const deck = await id("/api/decks", { title: "made" });
  const page = await id("/api/pages", { title: "Page", content: "made" });
  const ideas: Array<[string, string]> = [];
  const designs: string[] = [];
  const idea = async (text: string) => {
    ideas.push([await id("/api/ideas/text", { text }), text]);
    await until(async () => !/"status":"(sorting|transcribing)"/.test(await get(`/api/ideas/${ideas.at(-1)![0]}`)), "the idea to be sorted");
  };
  /** No browser runs here: a design is saved as one with no pictures. Each app start makes a new store. */
  const noPictures = () => delete (a.server.services.designProposals as unknown as { deps: { shoot?: unknown } }).deps.shoot;
  const design = async (screen: string) => {
    noPictures();
    const parsed = parseDesignSubmission({ title: screen, screen, kind: "new", html: `<main>${screen} שלום</main>`, notes: "made" });
    assert.ok(parsed.ok, JSON.stringify(parsed));
    designs.push(...(await a.server.services.designProposals!.add(parsed.value)));
    await until(async () => (await a.server.services.designProposals!.read(designs.at(-1)!))?.render !== "waiting", "the design's pictures");
  };
  /** One change in every store. */
  const change = (name: string): Array<[string, () => Promise<unknown>]> => [
    ["prompts", () => a.call("POST", "/api/prompts", { id: prompt, command: "switch", title: "Switch", text: name })],
    ["canvas", () => a.call("PUT", `/api/canvases/${canvas}`, { title: name })],
    ["sheet", async () => a.call("PUT", `/api/sheets/${sheet}`, { title: name, rev: await rev(`/api/sheets/${sheet}`) })],
    ["deck", async () => a.call("PUT", `/api/decks/${deck}`, { title: name, slides: (await a.call("GET", `/api/decks/${deck}`)).slides, rev: await rev(`/api/decks/${deck}`) })],
    ["page", () => a.call("PUT", `/api/pages/${page}`, { content: name })],
    ["design", () => a.call("POST", `/api/design-proposals/${designs[0]}/decide`, { state: "changes", note: name })],
  ];
  const check = async (last: string) => {
    noPictures();
    for (const path of ["/api/prompts", `/api/canvases/${canvas}`, `/api/sheets/${sheet}`, `/api/decks/${deck}`, `/api/pages/${page}`]) assert.ok((await get(path)).includes(last), `${path} after ${last}`);
    assert.equal((await a.server.services.designProposals!.read(designs[0]!))?.note, last, `the design's note after ${last}`);
    for (const [one, text] of ideas) assert.ok((await get(`/api/ideas/${one}`)).includes(text), `the idea "${text}" after ${last}`);
    for (const one of designs) assert.ok(await a.server.services.designProposals!.read(one), `${one} after ${last}`);
  };
  const step = async (name: string) => {
    await idea(`idea ${name}`);
    await design(`screen ${name}`);
    for (const [, write] of change(name)) await write();
    await check(name);
  };
  const held = async () => (await Promise.all(["prompts", "canvas/x", "sheet/x", "deck/x", "page/x", "idea/x", "design-proposal/x"].map((name) => kesherdKeeps(a.dataDir, name)))).filter(Boolean).length;

  await step("old at first");
  await a.toggle(true);
  await owners(true);
  // Only at the next start: this run writes as before.
  await step("switched, not restarted");
  assert.equal(await held(), 0);
  await a.restart();
  assert.equal(await held(), 7, "kesherd holds every store");
  await check("switched, not restarted");
  a.wrote.length = 0;
  await step("new");
  for (const store of ["prompts", "canvas/", "sheet/", "deck/", "page/", "idea/", "design-proposal/"]) assert.ok(a.wrote.some((w) => w.startsWith(`POST /store/${store}`)), `kesherd wrote ${store}`);

  // kesherd declines every write: a change fails and no file changes, so no write goes round it.
  const before = await dataFiles(a.dataDir);
  a.refuse.on = true;
  const refused = [
    ...change("refused"),
    ["a new prompt", () => a.call("POST", "/api/prompts", { command: "other", text: "x" })],
    ["a new canvas", () => a.call("POST", "/api/canvases", { title: "x" })],
    ["a new sheet", () => a.call("POST", "/api/sheets", { title: "x" })],
    ["a new deck", () => a.call("POST", "/api/decks", { title: "x" })],
    ["a new page", () => a.call("POST", "/api/pages", { title: "x" })],
    ["a new idea", () => a.call("POST", "/api/ideas/text", { text: "x" })],
  ] satisfies Array<[string, () => Promise<unknown>]>;
  for (const [what, write] of refused) await assert.rejects(write(), assert.AssertionError, `${what} is refused`);
  for (const path of [`prompts/${prompt}`, `canvases/${canvas}`, `sheets/${sheet}`, `decks/${deck}`, `pages/${page}`, `ideas/${ideas[0]![0]}`]) {
    assert.ok((await a.server.app.inject({ method: "DELETE", url: `/api/${path}` })).statusCode >= 400, `deleting ${path} is refused`);
  }
  a.refuse.on = false;
  assert.deepEqual(await dataFiles(a.dataDir), before);
  await check("new");

  // Off applies at the next save, without a restart.
  await owners(false);
  await step("old again, not restarted");
  assert.equal(await held(), 0);
  await a.restart();
  await check("old again, not restarted");
  await step("old again");
  await owners(true);
  await a.restart();
  assert.equal(await held(), 7);
  await check("old again");
  await step("new once more");

  // The main toggle off gives the stores back too.
  await a.toggle(false);
  await step("the toggle off");
  await a.restart();
  await check("the toggle off");
  await a.toggle(true);
  await a.restart();
  assert.equal(await held(), 7);
  // A deletion made by kesherd is one for the app too.
  for (const path of [`canvases/${canvas}`, `sheets/${sheet}`, `decks/${deck}`, `pages/${page}`, `ideas/${ideas[0]![0]}`, `prompts/${prompt}`]) assert.ok((await a.server.app.inject({ method: "DELETE", url: `/api/${path}` })).statusCode < 300, path);
  await a.toggle(false);
  const left = await dataFiles(a.dataDir);
  for (const gone of [`canvases/${canvas}.json`, `sheets/${sheet}.json`, `decks/${deck}.json`, `pages/${page}.json`, `ideas/${ideas[0]![0]}.json`]) assert.ok(!(gone in left), `${gone} is deleted`);
  assert.ok(!left["prompts.json"]!.includes(prompt));
});

// The group is not ready and nothing reads its owner, so there are no tool stores to move yet: this holds only the
// setting, while kesherd writes config.json (the settings switch).
test("the chat tools' switch set by hand: kept while kesherd writes the settings, cannot be turned on again, and nothing else is lost", { skip: !process.env.KESHERD_BIN }, async (t) => {
  const a = await app(t, false);
  const owners = async () => (JSON.parse(await readFile(join(a.dataDir, "config.json"), "utf8")) as { kesherd: { owners?: Record<string, string> } }).kesherd.owners ?? {};
  const tools = async () => ((await a.call("GET", "/api/rust-groups")).groups as Array<{ id: string; on: boolean; switchable: boolean }>).find((g) => g.id === "tools")!;
  const refused = async () => assert.equal((await a.server.app.inject({ method: "PUT", url: "/api/rust-groups/tools", payload: { owner: "kesherd" } })).statusCode, 409);
  await a.call("PUT", "/api/settings", { activeModels: { chat: "fake/m" } });
  const chat = String((await a.call("POST", "/api/conversations", { kind: "chat" })).id);
  await a.say(chat, "off");

  await a.toggle(true);
  await a.call("PUT", "/api/rust-groups/settings", { owner: "kesherd" });
  await a.restart();
  await refused();
  a.server.services.config.kesherd.owners = { ...a.server.services.config.kesherd.owners, tools: "kesherd" };
  await a.server.services.saveConfig();
  await a.restart();
  await a.say(chat, "on");
  assert.deepEqual([(await tools()).on, (await owners())["tools"]], [true, "kesherd"]);

  await a.call("PUT", "/api/rust-groups/tools", { owner: "app" });
  await a.restart();
  await a.say(chat, "off again");
  await refused();
  assert.deepEqual([(await tools()).on, (await tools()).switchable, (await owners())["tools"], (await owners())["settings"]], [false, false, "app", "kesherd"]);
  assert.deepEqual(await userTexts(a, chat), ["off", "on", "off again"]);
  assert.equal(a.server.services.config.activeModels.chat, "fake/m");
});

// The card does not offer the models group (not ready), so its setting is written as config.json would hold it. No model
// is loaded here: kesherd has no engine host, and its model routes are gates that leave every request to the app.
test("the local models' setting: off, on and off again loses no model file, folder, load setting or download", { skip: !process.env.KESHERD_BIN, timeout: 240_000 }, async (t) => {
  const a = await app(t, false);
  const models = join(a.dataDir, "models");
  const extra = await mkdtemp(join(tmpdir(), "kesher-toggle-models-"));
  t.after(() => rmRetry(extra));
  const files = [join(models, "made.gguf"), join(extra, "added.gguf")];
  await mkdir(models, { recursive: true });
  for (const file of files) await writeFile(file, `GGUF made up ${file} שלום`);
  const bytes = async () => Promise.all(files.map((f) => readFile(f, "utf8")));
  const made = await bytes();
  const ctx = new Map<string, number>();
  const jobs: string[] = [];
  const downloads = () => a.server.services.downloads;

  /** A load setting for each model and a paused download, then everything made so far is read again. */
  const step = async (name: string) => {
    for (const path of files) {
      ctx.set(path, 1024 * (jobs.length + files.indexOf(path) + 1));
      await a.call("PUT", "/api/models/load-settings", { path, settings: { ctx: ctx.get(path) } });
    }
    // Paused: nothing is fetched. One into the engines folder (the app's to fetch), one into the models (kesherd's).
    for (const folder of [join(a.dataDir, "engines"), models]) jobs.push(downloads().enqueue({ url: "http://127.0.0.1:1/x", dest: join(folder, `${jobs.length}.bin`) }, true).id);
    await check(name);
  };
  const check = async (last: string) => {
    assert.deepEqual(await bytes(), made, `the model files after ${last}`);
    for (const path of files) {
      const got = await a.call("GET", `/api/models/load-settings?path=${encodeURIComponent(path)}`);
      assert.deepEqual(got.settings, { ctx: ctx.get(path) }, `the load settings after ${last}`);
    }
    const folders = (await a.call("GET", "/api/models/folders")).folders as Array<{ folder: string }>;
    assert.deepEqual(folders.map((f) => f.folder), [extra], `the added folder after ${last}`);
    await until(() => jobs.every((id) => downloads().get(id)?.status === "paused"), `the downloads after ${last}`);
    assert.equal(downloads().list().length, jobs.length, `no download is doubled after ${last}`);
  };
  /** kesherd's own answer on a model route, asked as the app's forwarding would: 501 leaves it to the app. */
  const ask = (path: string) => fetch(`${a.url}/api/models/load-settings?path=${encodeURIComponent(path)}`, { headers: { authorization: `Bearer ${TOKEN}`, "x-kesher-data": encodeURIComponent(a.dataDir) } });
  const gate = async (path: string) => (await ask(path)).status;
  const lock = () => readFile(join(a.dataDir, "kesherd", "models.owner")).then(() => true, () => false);
  const owner = async (value: "app" | "kesherd") => {
    a.server.services.config.kesherd.owners = { ...a.server.services.config.kesherd.owners, models: value };
    await a.server.services.saveConfig();
  };
  const held = async () => {
    await a.restart();
    await until(() => downloads().inKesherd === a.server.services.config.kesherd.enabled, "who holds the download list");
  };

  await a.call("PUT", "/api/models/folders", { folders: [{ folder: extra, source: "Folder" }] });
  await step("old at first");

  await a.toggle(true);
  await held();
  const refused = await a.server.app.inject({ method: "PUT", url: "/api/rust-groups/models", payload: { owner: "kesherd" } });
  assert.equal(refused.statusCode, 409, refused.body);
  assert.equal(await gate(files[0]!), 501);
  assert.equal(await lock(), false, "not chosen: kesherd takes no lock");
  await check("the main toggle on");

  await owner("kesherd");
  assert.equal(await gate(files[0]!), 501, "a model file is left to the app");
  assert.equal(await gate(join(a.dataDir, "config.json")), 503, "the app's own files are refused by the guard");
  assert.equal(await lock(), true);
  await step("new, without a restart");
  await held();
  await check("new, without a restart");
  await step("new, after a restart");

  // Back by the card's own switch, which is always allowed.
  await a.call("PUT", "/api/rust-groups/models", { owner: "app" });
  assert.equal(await gate(files[0]!), 501);
  await step("old again, without a restart");
  await held();
  await check("old again, without a restart");
  await step("old again, after a restart");

  await owner("kesherd");
  await held();
  await check("new once more");
  // The main toggle off, with the group's setting left on.
  await a.toggle(false);
  await held();
  await check("the main toggle off");
  await step("the main toggle off");
});

/** The connectors group's own files, by their place under the data folder, with their text. */
async function connectorFiles(dataDir: string): Promise<Record<string, string>> {
  const found: Record<string, string> = {};
  for (const name of await readdir(dataDir, { recursive: true })) {
    const path = name.replaceAll("\\", "/");
    if (/^mcp(-auth|-pins|-tools-cache)?\.json$/.test(path) || /^plugin-data\/[^/]+\/storage\/[^/]+\.json$/.test(path)) found[path] = await readFile(join(dataDir, name), "utf8");
  }
  return found;
}

// The group has no switch of its own (rust-groups/connectors.ts): the main toggle alone moves the few reads and settings
// patches kesherd serves for it, and the app stays the only writer.
test("connectors and plugins: the engine off, on and off again loses no setting, server or saved value", { skip: !process.env.KESHERD_BIN, timeout: 240_000 }, async (t) => {
  const a = await app(t, false);
  const call = a.call;
  const server = (name: string) => ({ id: "made-up", name, transport: "stdio", command: "made-up-program", args: ["--made-up"], env: { MADE_UP_KEY: "made-up value" }, enabled: false });
  /** One change of everything, each naming the step. */
  const step = async (name: string, on: boolean) => {
    await a.call("PUT", "/api/mcp/servers", server(name));
    await a.call("PUT", "/api/plugins/made-up/storage/note", { value: { name, text: "שלום 😀" } });
    await a.call("PUT", "/api/plugins/made-up", { enabled: false });
    await a.call("PUT", "/api/claude-plugins/sandbox", { on });
    await a.call("PUT", "/api/claude-plugins/auto-update", { on, hours: on ? 5 : 7 });
    await a.call("PUT", "/api/mcp-server", { enabled: on });
    await a.call("PUT", "/api/parts/simple", { simple: on });
    await a.call("PUT", "/api/connector-tools/areas", { area: "design", on });
    await check(name, on);
  };
  const check = async (name: string, on: boolean) => {
    assert.deepEqual((await a.call("GET", "/api/plugins/made-up/storage/note")).value, { name, text: "שלום 😀" }, `the plugin's value after ${name}`);
    assert.ok(JSON.stringify(await a.call("GET", "/api/mcp")).includes(name), `the server after ${name}`);
    const config = JSON.parse(await readFile(join(a.dataDir, "config.json"), "utf8")) as {
      plugins: Record<string, { enabled: boolean }>;
      claudePlugins: { sandbox: boolean; autoUpdate: boolean; autoUpdateHours: number };
      mcpServer: { enabled: boolean; areas: Record<string, boolean> };
      onboarding: { simple: boolean };
    };
    assert.deepEqual(
      [config.plugins["made-up"]?.enabled, config.claudePlugins.sandbox, config.claudePlugins.autoUpdate, config.claudePlugins.autoUpdateHours, config.mcpServer.enabled, config.mcpServer.areas.design, config.onboarding.simple],
      [false, on, on, on ? 5 : 7, on, on, on],
      `the settings after ${name}`,
    );
  };
  /** Switching and starting again rewrite none of the group's files. */
  const untouched = async (what: string, change: () => Promise<void>) => {
    const before = await connectorFiles(a.dataDir);
    await change();
    assert.deepEqual(await connectorFiles(a.dataDir), before, what);
  };

  /** The group's reads kesherd serves, and what the app answers for them. */
  const reads = ["/api/jobs", "/api/skills", "/api/mini-apps", "/api/plugins/dev", "/api/plugins/made-up/storage/note"];
  const answers = async () => {
    const found: unknown[] = [];
    for (const path of reads) found.push((await a.server.app.inject({ method: "GET", url: path })).json());
    return found;
  };

  await call("POST", "/api/skills", { name: "made-up-skill", description: "שלום 😀", body: "Made up." });
  await step("old at first", true);
  const byTheApp = await answers();
  assert.deepEqual(Object.keys(await connectorFiles(a.dataDir)).filter((f) => !/pins|tools-cache/.test(f)).sort(), ["mcp-auth.json", "mcp.json", "plugin-data/made-up/storage/note.json"]);
  assert.deepEqual(a.wrote, [], "kesherd is not asked while the toggle is off");

  await untouched("the toggle on", async () => {
    await a.toggle(true);
    await a.restart();
  });
  await check("old at first", true);
  const asked: string[] = [];
  const through = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const r = await through(input, init);
    // A list is asked with a POST (`/api/skills`).
    if (r.status === 200) asked.push(new URL(String(input)).pathname);
    return r;
  };
  assert.deepEqual(await answers(), byTheApp, "both engines answer the reads the same");
  globalThis.fetch = through;
  for (const path of reads) assert.ok(asked.includes(path), `kesherd answered ${path}`);
  await step("new", false);
  for (const path of ["plugins/made-up", "claude-plugins/sandbox", "claude-plugins/auto-update", "mcp-server", "parts/simple"]) assert.ok(a.wrote.includes(`PUT /api/${path}`), `kesherd answered the patch of ${path}`);

  // The group itself cannot be chosen, and an owner written by hand in config.json moves nothing.
  const refused = await a.server.app.inject({ method: "PUT", url: "/api/rust-groups/connectors", payload: { owner: "kesherd" } });
  assert.equal(refused.statusCode, 409, refused.body);
  a.server.services.config.kesherd.owners = { ...a.server.services.config.kesherd.owners, connectors: "kesherd" };
  await a.server.services.saveConfig();
  await a.restart();
  const slot = ((await a.call("GET", "/api/rust-groups")).groups as Array<{ id: string; ready: boolean; on: boolean }>).find((g) => g.id === "connectors");
  assert.deepEqual([slot?.ready, slot?.on], [false, false]);
  await check("new", false);

  await untouched("the toggle off", async () => {
    await a.toggle(false);
    await a.restart();
  });
  await check("new", false);
  await step("old again", true);

  await untouched("the toggle on again", async () => {
    await a.toggle(true);
    await a.restart();
  });
  await check("old again", true);
});

// The turns routes of CP9-f: with the lock held by hand, what kesherd changes in the app's own files is read and gone on
// from by the app, and with the lock given back they are declined.
for (const sessions of [false, true]) test(`kesherd's undo and branch under the chat turns lock, then the app again (chat storage ${sessions ? "on" : "off"})`, { skip: !process.env.KESHERD_BIN, timeout: 240_000 }, async (t) => {
  const work = await mkdtemp(join(tmpdir(), "kesher-toggle-work-"));
  t.after(() => rmRetry(work));
  const a = await app(t, sessions, { roots: [work] });
  await a.call("PUT", "/api/settings", { activeModels: { chat: "fake/m" } });
  const chat = String((await a.call("POST", "/api/conversations", { kind: "code", mode: "auto-edit", workspace: work })).id);
  await a.say(chat, "write note");
  assert.equal(await readFile(join(work, "note.txt"), "utf8"), "note");
  const before = await a.saved(chat);
  const receipt = before.events.find((e) => e.type === "receipt");
  assert.ok(receipt?.type === "receipt", "the run left a receipt");
  await a.toggle(true);
  await a.restart();
  const headers = { authorization: `Bearer ${TOKEN}`, "x-kesher-data": encodeURIComponent(a.dataDir), "x-kesher-folder": encodeURIComponent(work), "content-type": "application/json" };
  const ask = async (path: string, body: object) => {
    const r = await fetch(`${a.url}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json().catch(() => undefined)) as Record<string, unknown> };
  };
  const undo = `/api/conversations/${chat}/runs/${receipt.run}/undo`;
  const branch = `/api/conversations/${chat}/branch`;
  const seq = before.events.findLast((e) => e.type === "assistant")!.seq;
  for (const path of [undo, branch]) assert.equal((await ask(path, { seq })).status, 503, `${path} while the app has the turns`);
  assert.equal((await ask("/api/turns/owner", { owner: "kesherd" })).status, 200);
  assert.deepEqual((await ask(undo, {})).body, { files: ["note.txt"], conflicts: [] });
  await assert.rejects(readFile(join(work, "note.txt")), "the new file is gone");
  const made = await ask(branch, { seq });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal((await ask("/api/turns/owner", { owner: "app" })).status, 200);
  for (const path of [undo, branch]) assert.equal((await ask(path, { seq })).status, 503, `${path} after`);
  await a.toggle(false);
  await a.restart();
  const after = await a.saved(chat);
  assert.deepEqual(after.events.slice(0, before.events.length), before.events, "every earlier event stays");
  assert.deepEqual(after.events.slice(before.events.length).map((e) => e.type), ["undo_run"]);
  const open = await a.call("GET", `/api/conversations/${chat}`);
  assert.ok(JSON.stringify(open).includes("undo_run"));
  const copy = await a.call("GET", `/api/conversations/${String(made.body.id)}`);
  assert.deepEqual(copy.branchOf, { id: chat, seq, title: before.title });
  assert.ok(JSON.stringify(await a.call("GET", "/api/conversations")).includes(String(made.body.id)), "the app lists the branch");
  await a.say(chat, "go on");
  await a.say(String(made.body.id), "in the branch");
  assert.deepEqual(await userTexts(a, chat), ["write note", "go on"]);
  assert.deepEqual(await userTexts(a, String(made.body.id)), ["write note", "in the branch"]);
});

// The group is not ready, so the app takes it only when a test says it is. kesherd has no key here, so its run ends in
// an error: what is checked is who runs the turn and writes the chat.
test("the chat turns group made ready: a message runs in kesherd and streams to the page, and off gives the chat back", { skip: !process.env.KESHERD_BIN, timeout: 240_000 }, async (t) => {
  const a = await app(t, false, { turnsReady: true });
  await a.call("PUT", "/api/settings", { activeModels: { chat: "fake/m" } });
  const chat = String((await a.call("POST", "/api/conversations", { kind: "chat", mode: "auto-edit" })).id);
  await a.say(chat, "before");
  // A connection kesherd can ask: a chat on any other stays the app's. Nothing answers at its address.
  await a.call("POST", "/api/providers", { id: "away", type: "openai-compatible", location: "cloud", baseUrl: "http://127.0.0.1:1/v1" });
  await a.call("PATCH", `/api/conversations/${chat}`, { modelId: "away/m" });
  await a.toggle(true);
  a.server.services.config.kesherd.owners = { ...a.server.services.config.kesherd.owners, turns: "kesherd" };
  await a.server.services.saveConfig();
  await a.restart();
  const send = (url: string, payload: object) => a.server.app.inject({ method: "POST", url, payload });
  const sent = await send(`/api/conversations/${chat}/messages`, { text: "in the new engine" });
  assert.equal(sent.statusCode, 200, sent.body);
  const again = await send(`/api/conversations/${chat}/retry`, {});
  assert.equal(again.statusCode, 200, again.body);
  // The app's own turn is not refused: it waits for kesherd's run to end, then runs in the app.
  await a.server.services.conversations.send(chat, "by the app");
  await until(async () => (await a.saved(chat)).events.some((e) => e.type === "status" && e.status === "error"), "kesherd's run to end");
  await until(async () => (await userTexts(a, chat)).includes("by the app"), "the app's own turn");
  const address = await a.server.app.listen({ port: 0, host: "127.0.0.1" });
  const stream = await fetch(`${address}/api/conversations/${chat}/events`, { signal: AbortSignal.timeout(30_000) });
  const reader = stream.body!.getReader();
  let text = "";
  while (!text.includes('"type":"info"')) {
    const piece = await reader.read();
    assert.ok(!piece.done, text);
    text += new TextDecoder().decode(piece.value);
  }
  await reader.cancel();
  assert.ok(text.includes("in the new engine"), text);
  assert.ok(JSON.stringify(await a.call("GET", `/api/conversations/${chat}`)).includes("in the new engine"), "the app reads it from the file");

  a.server.services.config.kesherd.owners = {};
  await a.server.services.saveConfig();
  await a.call("PATCH", `/api/conversations/${chat}`, { modelId: "fake/m" });
  await a.say(chat, "after");
  assert.deepEqual(await userTexts(a, chat), ["before", "in the new engine", "by the app", "after"]);
});

// The group is not ready, so "on" is what config.json can be made to hold by hand: the app must keep the turns, ask for a
// lock kesherd still holds, and lose no chat, approval or saved rule.
for (const sessions of [false, true]) test(`the chat turns group off, on and off again (chat storage ${sessions ? "on" : "off"}): the app keeps every turn, approval and saved rule`, { skip: !process.env.KESHERD_BIN, timeout: 240_000 }, async (t) => {
  const a = await app(t, sessions);
  await a.call("PUT", "/api/settings", { activeModels: { chat: "fake/m" } });
  const chat = String((await a.call("POST", "/api/conversations", { kind: "chat", mode: "ask" })).id);
  const texts: string[] = [];
  const asked = () => a.server.services.conversations.pendingApprovals();
  /** A turn whose tool asks; answered as given. */
  const approve = async (name: string, decision: "always" | "deny") => {
    texts.push(`write ${name}`);
    await a.server.services.conversations.send(chat, `write ${name}`);
    await until(() => asked().length === 1, `the card of ${name}`);
    await a.call("POST", `/api/conversations/${chat}/approvals/${asked()[0]!.requestId}`, { decision });
    await until(async () => {
      const answered = await a.saved(chat).then((c) => c.events.filter((e) => e.type === "approval_result").length, () => 0);
      return answered === texts.length && !a.server.services.conversations.activity()[chat];
    }, `the end of ${name} in the file`);
  };
  /** A turn under the saved rule: it ends with no card. */
  const ruled = async (name: string) => {
    texts.push(`write ${name}`);
    await a.say(chat, `write ${name}`);
    assert.deepEqual(asked(), [], `no card for ${name}`);
  };
  const rules = () => a.server.services.config.permissions.map((p) => `${p.tool} ${p.scope} ${p.conversationId}`);
  const check = async (last: string) => {
    assert.deepEqual(await userTexts(a, chat), texts, `the chat after ${last}`);
    const answers = (await a.saved(chat)).events.flatMap((e) => (e.type === "approval_result" ? [e.decision] : []));
    assert.deepEqual(answers, ["deny", "always"], `the answered cards after ${last}`);
    assert.deepEqual(rules(), [`write_file conversation ${chat}`], `the saved rule after ${last}`);
  };
  const group = async () => ((await a.call("GET", "/api/rust-groups")).groups as Array<{ id: string; ready: boolean; on: boolean }>).find((g) => g.id === "turns")!;
  /** As config.json would hold it by hand: the card does not offer the group. */
  const choose = async (owner: "app" | "kesherd") => {
    a.server.services.config.kesherd.owners = { ...a.server.services.config.kesherd.owners, turns: owner };
    await a.server.services.saveConfig();
  };
  const ask = async (method: "GET" | "POST", body?: object) => {
    const url = `${a.url}/api/turns/owner`;
    const headers = { authorization: `Bearer ${TOKEN}`, "x-kesher-data": encodeURIComponent(a.dataDir), "content-type": "application/json" };
    const r = await fetch(url, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    assert.equal(r.status, 200, `${method} ${url}`);
    return (await r.json()) as { owner: string; closed: string[] };
  };

  await approve("denied", "deny");
  await approve("allowed", "always");
  await check("old at first");
  assert.deepEqual(a.wrote.filter((w) => w.includes("turns")), []);

  await a.toggle(true);
  const refused = await a.server.app.inject({ method: "PUT", url: "/api/rust-groups/turns", payload: { owner: "kesherd" } });
  assert.equal(refused.statusCode, 409);
  await choose("kesherd");
  assert.deepEqual([(await group()).ready, (await group()).on], [false, false]);
  // Left held, as by another version of the app.
  assert.deepEqual(await ask("POST", { owner: "kesherd" }), { owner: "kesherd", closed: ["model", "tools", "approvals"] });
  a.wrote.length = 0;
  await a.restart();
  await until(async () => (await ask("GET")).owner === "app", "the app to have the turns");
  await ruled("on");
  await a.restart();
  await ruled("onagain");
  await check("on");
  assert.deepEqual(a.wrote.filter((w) => w.includes("turns")), ["POST /api/turns/owner"], "the app only gave the lock back");

  await choose("app");
  await a.restart();
  await ruled("off");
  await check("off, with the main toggle on");
  await a.toggle(false);
  await a.restart();
  await ruled("offagain");
  await check("off");
});
