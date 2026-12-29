/**
 * The switch against a built kesherd: KESHERD_BIN=<path to the program> (skipped without it). The same scenario with
 * `kesherd.sessions` off and on leaves the same chat, and with it on kesherd is the file's one writer.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test, type TestContext } from "node:test";
import { gunzipSync } from "node:zlib";
import type { ProviderFactory } from "@kesher/providers";
import type { AgentMessage, Conversation } from "@kesher/shared";
import { createKesherServer } from "./server.js";
import { rmRetry } from "./test-util.js";
import { kesherdData } from "./test-utils.js";

process.env.KESHER_CHECKPOINTS_MIN_FREE_GB = "0";
// With a second drive (the Windows runner's D:) a server moves the whole process's temp folder there, so the two runs
// that are compared get data folders of different paths and lengths, outside this test's own temp.
process.env.KESHER_NO_DATA_DRIVE = "1";

const skip = !process.env.KESHERD_BIN;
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
      const last = req.messages.at(-1) as AgentMessage;
      const asked = req.messages[0]?.content ?? "";
      if (/check whether a goal/.test(asked)) return { text: '{"done": true}', toolCalls: [] };
      if (req.tools.length === 0 && /summar/i.test(asked)) return { text: "The earlier part, in short.", toolCalls: [] };
      if (last.role === "user" && /write\s*$/.test(last.content) && req.tools.some((t) => t.name === "write_file")) {
        return { text: "I'll write the file.", toolCalls: [{ id: "w1", name: "write_file", arguments: { path: "out.txt", content: "x" } }] };
      }
      const text = `answer ${/zulu\s*$/.test(last.content) ? "zulu" : "kilo"} שלום 😀`;
      onText?.(text);
      return { text, toolCalls: [] };
    },
  }),
};

async function until(check: () => Promise<boolean> | boolean, what: string): Promise<void> {
  const end = Date.now() + 20_000;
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

/** A kesherd for this data folder; `restart` kills it and starts another at the same address. */
async function kesherd(dataDir: string) {
  const port = await freePort();
  const env = { ...process.env, KESHERD_TOKEN: TOKEN, ...(await kesherdData(dataDir)) };
  const url = `http://127.0.0.1:${port}`;
  let child: ReturnType<typeof spawn> | undefined;
  const stop = async () => {
    const c = child;
    child = undefined;
    if (!c || c.exitCode !== null) return;
    const gone = new Promise((done) => c.once("exit", done));
    c.kill("SIGKILL");
    await gone;
  };
  const start = async () => {
    child = spawn(process.env.KESHERD_BIN!, ["--port", String(port)], { env, stdio: "ignore" });
    await until(() => fetch(`${url}/v1/health`, { headers: { authorization: `Bearer ${TOKEN}` } }).then((r) => r.ok, () => false), "kesherd to start");
  };
  await start();
  return { link: { target: async () => ({ url, token: TOKEN }), stop: () => undefined }, stop, restart: async () => (await stop(), start()) };
}

/** A server with the settings as given, on a data folder of its own, with a real kesherd. */
async function app(t: TestContext, sessions: boolean) {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-switch-"));
  await writeFile(join(dataDir, "config.json"), JSON.stringify({ kesherd: { enabled: true, sessions } }));
  const host = await kesherd(dataDir);
  const calls: string[] = [];
  /** Answers to lose, once each: the command's name, or `next` for the first one with items. */
  const lose = new Set<string>();
  const real = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    if (!path.includes("/v1/sessions")) return real(input, init);
    calls.push(`${init?.method ?? "GET"} ${new URL(path).pathname}`);
    const answer = await real(input, init);
    const cmd = path.endsWith("/command") ? String((JSON.parse(String(init?.body)) as { cmd: string }).cmd) : "";
    if (cmd && lose.delete(cmd)) throw new TypeError("the answer was lost");
    if (path.endsWith("/next") && lose.has("next") && ((await answer.clone().json()) as { items?: unknown[] }).items?.length) {
      lose.delete("next");
      throw new TypeError("the answer was lost");
    }
    return answer;
  };
  const start = async () => {
    const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [], kesherd: host.link });
    server.services.registry.registerFactory(factory);
    // Added by each start: the factory is not there when the settings are read.
    await server.app.inject({ method: "POST", url: "/api/providers", payload: { id: "fake", type: "scripted" } });
    return server;
  };
  let server = await start();
  await server.app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
  t.after(async () => {
    globalThis.fetch = real;
    // The server first: it writes what is left through kesherd.
    await server.close();
    await host.stop();
    await rmRetry(dataDir);
  });
  const create = async (body: Record<string, unknown> = { kind: "chat" }) => ((await server.app.inject({ method: "POST", url: "/api/conversations", payload: body })).json() as { id: string }).id;
  const file = async (id: string) => {
    const bytes = await readFile(join(dataDir, "library", "conversations", `${id}.json`));
    return JSON.parse((bytes[0] === 0x1f ? gunzipSync(bytes) : bytes).toString("utf8")) as Conversation;
  };
  return { dataDir, host, calls, lose, create, file, get server() { return server; }, restartApp: async () => (await server.close(), (server = await start())) };
}

/** The file without what differs from run to run. */
function bare(c: Conversation): unknown {
  const { id: _id, createdAt: _c, updatedAt: _u, events, ...rest } = c;
  const same = { ...rest, events: events.filter((e) => e.type !== "status").map(({ seq: _s, at: _a, ...e }) => JSON.parse(JSON.stringify(e, (k, v: unknown) => (/At$|^ms$|Ms$|^at$/.test(k) ? undefined : v))) as unknown) };
  // Each message the model got carries the minute it was sent (todayLine), and two runs may fall in different minutes.
  // Only that day, date and time are replaced: the line, its place and its time zone are still compared.
  return JSON.parse(JSON.stringify(same).replace(/(\[KesherAI\] Now: )[A-Z][a-z]+day, \d{4}-\d\d-\d\d \d\d:\d\d(?= \()/g, "$1TIME")) as unknown;
}

const answers = (c: Conversation) => c.events.filter((e) => e.type === "assistant").map((e) => e.text);

async function talk(a: Awaited<ReturnType<typeof app>>, id: string): Promise<Conversation> {
  const { conversations } = a.server.services;
  await conversations.send(id, "kilo");
  await conversations.send(id, "zulu");
  await until(async () => answers(await a.file(id)).length === 2 && !conversations.activity()[id], "both answers in the file");
  return a.file(id);
}

test("the switch leaves the same chat as the app alone", { skip }, async (t) => {
  const off = await app(t, false);
  const alone = await talk(off, await off.create());
  assert.deepEqual(off.calls, [], "off: the sessions are never asked for");
  const on = await app(t, true);
  const id = await on.create();
  const told: string[] = [];
  on.server.services.library.onChange((c) => told.push(c.id));
  // Lost answers: the command goes again under its id, and `next` gives the items again.
  for (const name of ["send", "append", "done", "next"]) on.lose.add(name);
  const hosted = await talk(on, id);
  assert.ok(!on.lose.has("send") && !on.lose.has("append") && !on.lose.has("done"), "answers were lost");
  assert.ok(on.calls.includes(`POST /v1/sessions/${id}/command`), "on: kesherd took the chat");
  assert.ok(on.server.services.library.isHeld(id));
  assert.deepEqual(bare(hosted), bare(alone));
  assert.deepEqual(hosted.events.map((e) => e.seq), hosted.events.map((_e, i) => i + 1));
  await until(() => told.includes(id), "Drive and the history are told of the host's writes");
  // A member that is null in the chat stays a member.
  const library = on.server.services.library;
  await library.saveConversation({ ...(await library.getConversation(id))!, projectId: null, title: "renamed" });
  await until(async () => (await on.file(id)).title === "renamed", "the new title");
  assert.equal((await on.file(id)).projectId, null);
});

test("hosted: a card, a mode change, kesherd restarting and the app restarting lose nothing", { skip }, async (t) => {
  const a = await app(t, true);
  const id = await a.create({ kind: "code", workspace: await mkdtemp(join(tmpdir(), "kesher-ws-")) });
  const { conversations } = a.server.services;
  await conversations.send(id, "please write");
  await until(() => conversations.pendingApprovals().length === 1, "the card");
  const [card] = conversations.pendingApprovals();
  assert.ok((await conversations.open(id))!.session.approve(card!.requestId, "deny"));
  await until(async () => (await a.file(id)).events.some((e) => e.type === "approval_result") && !conversations.activity()[id], "the answer");
  assert.equal((await a.server.app.inject({ method: "PATCH", url: `/api/conversations/${id}`, payload: { mode: "auto-edit" } })).statusCode, 200);
  await until(async () => (await a.file(id)).mode === "auto-edit", "the mode");

  await a.host.restart();
  await conversations.send(id, "zulu");
  await until(async () => answers(await a.file(id)).some((t) => t.includes("zulu")), "the answer after kesherd restarted");
  const before = await a.file(id);
  assert.deepEqual(before.events.map((e) => e.seq), before.events.map((_e, i) => i + 1));
  assert.equal(before.events.filter((e) => e.type === "approval_result").length, 1);
  const users = before.events.filter((e) => e.type === "user");
  assert.equal(users.length, 2, JSON.stringify(users));

  const server = await a.restartApp();
  assert.deepEqual(bare(await a.file(id)), bare(before));
  await server.services.conversations.send(id, "kilo");
  await until(async () => answers(await a.file(id)).length === answers(before).length + 1, "the answer after the app restarted");
});

test("hosted: kesherd turned off gives the chats back, and another writer's file is never written over", { skip }, async (t) => {
  const a = await app(t, true);
  const id = await a.create();
  await talk(a, id);
  const { conversations, library } = a.server.services;
  assert.equal((await a.server.app.inject({ method: "PUT", url: "/api/kesherd", payload: { enabled: false } })).statusCode, 200);
  assert.equal(library.isHeld(id), false);
  await conversations.send(id, "kilo");
  await until(async () => answers(await a.file(id)).length === 3, "the app writes it now");

  const b = await app(t, true);
  const other = await b.create();
  await talk(b, other);
  // Someone else writes the file while kesherd holds the chat.
  const path = join(b.dataDir, "library", "conversations", `${other}.json`);
  const theirs = JSON.stringify({ ...(await b.file(other)), title: "theirs", updatedAt: "2030-01-01T00:00:00.000Z" });
  await writeFile(path, theirs);
  await b.server.services.conversations.send(other, "kilo");
  await until(async () => answers(await b.file(other)).length === 3, "the run goes on over the newer file");
  assert.equal((await b.file(other)).events.filter((e) => e.type === "user").length, 3);
});

/** Every K39 operation on a code chat: what the routes answered, the files on disk and the chats as saved. */
async function historyOps(a: Awaited<ReturnType<typeof app>>) {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  const extra = await mkdtemp(join(tmpdir(), "kesher-extra-"));
  const id = await a.create({ kind: "code", workspace });
  const { conversations } = a.server.services;
  const call = async (method: "GET" | "POST" | "PATCH", rest: string, payload?: Record<string, unknown>) => {
    const r = await a.server.app.inject({ method, url: `/api/conversations/${id}${rest}`, ...(payload ? { payload } : {}) });
    return { rest, status: r.statusCode, body: r.json() as Record<string, unknown> };
  };
  const out: unknown[] = [];
  const written = () => readFile(join(workspace, "out.txt"), "utf8").catch(() => "(none)");
  /** The run over and everything the session added in the file. */
  const settled = async () => {
    const { session } = (await conversations.open(id))!;
    await until(async () => !conversations.activity()[id] && (await a.file(id)).events.length === session.events.filter((e) => e.seq > 0).length, "the events in the file");
  };
  const write = async () => {
    const before = (await a.file(id)).events.filter((e) => e.type === "assistant").length;
    await conversations.send(id, "please write");
    await until(async () => (await a.file(id)).events.filter((e) => e.type === "assistant").length >= before + 2, "the written file's answer");
    await settled();
  };
  out.push(await call("PATCH", "", { mode: "auto-edit" }));

  await write();
  const run = [...(await a.file(id)).events].reverse().flatMap((e) => ("run" in e && typeof e.run === "string" ? [e.run] : []))[0]!;
  assert.ok(run, "the run has a record");
  out.push(await call("GET", `/runs/${run}/diff`), await call("POST", `/runs/${run}/undo`, {}), await written());
  await settled();

  // Before the next turn, which compacts by itself in so small a window.
  const compacted = await call("POST", "/compact");
  assert.equal(compacted.status, 200, JSON.stringify(compacted.body));
  await settled();
  out.push(compacted);

  await write();
  out.push(await call("POST", "/undo"), await written());
  await settled();

  await write();
  const checkpoint = [...(await a.file(id)).events].reverse().flatMap((e) => (e.type === "checkpoint" ? [e.id] : []))[0];
  assert.ok(checkpoint, "a checkpoint was taken");
  out.push(await call("POST", `/checkpoints/${checkpoint}/restore`), await written());
  await settled();

  const context = await call("GET", "/context");
  out.push({ status: context.status, messages: (context.body.messages as unknown[]).length, summary: context.body.summary });
  out.push(await call("POST", "/access", { path: extra }));
  await settled();

  const seq = (await a.file(id)).events.find((e) => e.type === "assistant")!.seq;
  const branch = await call("POST", "/branch", { seq });
  assert.equal(branch.status, 200, JSON.stringify(branch.body));
  const made = bare(await a.file(branch.body.id as string));

  out.push(await call("POST", "/goal", { goal: "be done" }));
  await until(async () => (await a.file(id)).events.some((e) => e.type === "note" && e.text.startsWith("Goal reached")), "the goal check");
  await settled();
  out.push(await call("GET", "/goal"));

  const same = (v: unknown) =>
    JSON.parse(
      JSON.stringify(v)
        .replaceAll(workspace, "WS")
        .replaceAll(extra, "EXTRA")
        .replaceAll(basename(workspace), "WS")
        .replaceAll(basename(extra), "EXTRA")
        .replaceAll(id, "CHAT")
        .replaceAll(run, "RUN")
        .replace(/"(callId|run|toolCallId)":"[\w-]+"/g, '"$1":"ID"')
        .replace(/"id":"[\w-]+","name"/g, '"id":"ID","name"')
        .replace(/\[KesherAI\] Now: [^"\\]*/g, "NOW")
        .replace(/[0-9a-f]{40}/g, "COMMIT")
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "UUID")
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME"),
    ) as unknown;
  return { answers: same(out), chat: same(bare(await a.file(id))), branch: same(made) };
}

test("hosted: undo, run undo, checkpoint restore, compact, context, access, branch and goal leave what the app alone leaves", { skip }, async (t) => {
  const off = await app(t, false);
  const alone = await historyOps(off);
  assert.deepEqual(off.calls, []);
  const on = await app(t, true);
  const hosted = await historyOps(on);
  assert.ok(on.calls.some((c) => c.endsWith("/command")), "on: kesherd took the chat");
  // Each one did its work: two matching refusals would prove nothing.
  const statuses = (alone.answers as unknown[]).flatMap((a) => (typeof a === "object" ? [(a as { status: number }).status] : []));
  assert.deepEqual(statuses, statuses.map(() => 200));
  assert.deepEqual(hosted.answers, alone.answers);
  assert.deepEqual(hosted.chat, alone.chat);
  assert.deepEqual(hosted.branch, alone.branch);
});

/** The K36 and K37 routes over a chat the host owns and one nobody opened: the answers, the list and the files left. */
async function chatRoutes(a: Awaited<ReturnType<typeof app>>) {
  const workspace = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  const { conversations, library } = a.server.services;
  const call = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: Record<string, unknown>) => {
    const r = await a.server.app.inject({ method, url, ...(payload ? { payload } : {}) });
    return { status: r.statusCode, body: r.json() as Record<string, unknown> };
  };
  const out: unknown[] = [];
  const project = (await call("POST", "/api/projects", { name: "P", workspace })).body.id as string;
  out.push(await call("PATCH", `/api/projects/${project}`, { name: "Q", instructions: "be short" }));
  const open = await a.create({ kind: "chat", projectId: project });
  const closed = await a.create({ kind: "chat", projectId: project });
  await talk(a, open);
  /** The file as the chat is now: the host writes it a moment after the answer. */
  const saved = async (id: string) => {
    const now = async () => JSON.stringify(bare(await a.file(id)));
    const held = async () => JSON.stringify(bare((await library.getConversation(id))!));
    await until(async () => (await now()) === (await held()), "the file as the chat is");
  };
  await saved(open);
  for (const id of [open, closed]) {
    const url = `/api/conversations/${id}`;
    out.push(await call("PATCH", url, { title: `t ${id === open ? 1 : 2}`, pinned: true, toolsOff: ["web"], thinking: "low" }));
    await saved(id);
    for (const rest of ["", "/peek", "/handoff", "/environment", "/setup", "/worktree"]) out.push(await call("GET", url + rest));
  }
  out.push(await call("PATCH", `/api/conversations/${open}`, { thinking: null, projectId: null }), await call("PATCH", `/api/conversations/${open}`, { projectId: project }));
  await saved(open);
  /** Every page of the sidebar's list, in one order whatever the two chats' stamps were. */
  const list = async (query = "") => {
    const r = (await a.server.app.inject({ method: "GET", url: `/api/conversations${query}` })).json() as Array<{ title: string }>;
    return r.sort((x, y) => x.title.localeCompare(y.title));
  };
  out.push(await list(), await list(`?projectId=${project}`), await call("GET", "/api/conversations/activity"));
  out.push(await call("DELETE", `/api/projects/${project}`), await call("GET", "/api/projects"));
  await saved(open);
  await saved(closed);
  out.push(await list());
  const files = [bare(await a.file(open)), bare(await a.file(closed))];
  assert.deepEqual([(await a.file(open)).projectId, (await a.file(closed)).projectId], [null, null]);
  const test = await a.create({ kind: "chat", test: true });
  await talk(a, test);
  out.push(await call("POST", "/api/conversations/cleanup-tests", { olderThanHours: 0 }));
  const hosted = library.isHeld(open);
  out.push(await call("DELETE", `/api/conversations/${open}`), await call("GET", `/api/conversations/${open}`), await list());
  assert.equal(conversations.activity()[open], undefined);
  // Nothing the host still had is written back.
  await new Promise((r) => setTimeout(r, 1_000));
  for (const id of [open, test]) await assert.rejects(a.file(id), { code: "ENOENT" });
  const ids = [open, closed, test, project];
  /** A path as the JSON text holds it (Windows separators are escaped). */
  const json = (s: string) => JSON.stringify(s).slice(1, -1);
  const same = JSON.parse(
    ids
      .reduce((s, id, i) => s.replaceAll(id, `ID${i}`), JSON.stringify(out).replaceAll(json(a.dataDir), "DATA").replaceAll(json(workspace), "WS").replaceAll(basename(workspace), "WS"))
      .replace(/"(id|callId|run|toolCallId)":"[0-9a-f-]{36}"/g, '"$1":"ID"')
      .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME")
      .replace(/"(seq|ms|at|statusSince|size|waitMs|writeMs|[a-zA-Z]+Ms)":\d+/g, '"$1":0'),
  ) as unknown;
  return { answers: same, files, hosted };
}

test("hosted: the project and chat routes leave what the app alone leaves", { skip }, async (t) => {
  const off = await app(t, false);
  const alone = await chatRoutes(off);
  assert.deepEqual(off.calls, []);
  const on = await app(t, true);
  const hosted = await chatRoutes(on);
  assert.ok(hosted.hosted && !alone.hosted, "on: kesherd held the chat");
  // Each one did its work (the only refusal is the deleted chat's read): matching refusals would prove nothing.
  const statuses = (alone.answers as Array<{ status?: number }>).flatMap((r) => (r.status ? [r.status] : []));
  assert.deepEqual(statuses.filter((s) => s !== 200), [404]);
  assert.deepEqual(hosted.answers, alone.answers);
  assert.deepEqual(hosted.files, alone.files);
});
