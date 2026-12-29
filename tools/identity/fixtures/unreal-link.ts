/**
 * GE1.1 (docs/RUST_TASKS.md): a recording of the messages between KesherAI and the Unreal editor, over a real WebSocket
 * on 127.0.0.1 with a fake editor, as the TypeScript does it today. A made-up project in a temporary folder; no engine.
 *
 * Writes `unreal-link.jsonl`; `packages/core/src/unreal-link.scenarios.test.ts` holds it to the TypeScript. One line
 * per part: `link` (hello, answers, errors, events, a second editor, a disconnect), `queued` (changes made with the
 * editor closed, applied when it connects) and `close` (closing the editor). Message ids read as `ID1`, `ID2` in the
 * order first seen, times as `NOW`, the temporary folder as `ROOT`. Single commands are in `unreal-bridge.ts`.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/unreal-link.ts`.
 *
 * Host calls (what a port of this part must be given):
 * - The editor's WebSocket (this computer only): text messages in and out, close, request time limits.
 * - Random ids, the clock.
 * - Files under the Unreal folder: `last.json`, `queue.json`, the kept list, graphs and compile records; the project's
 *   `.uproject` and asset file times (clashes).
 * - Running a headless editor, the checkpoint before a sync, whether the editor's process still runs.
 * - Events to the screens (`connected`, `play`, `changed`, `disconnected`) and the sync report.
 */
import { once } from "node:events";
import { realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import WebSocket, { WebSocketServer } from "../../../packages/core/node_modules/ws/wrapper.mjs";
import { UnrealBridge } from "../../../packages/core/src/unreal-bridge.js";
import { writeGolden } from "../golden.mjs";

type Obj = Record<string, unknown>;

const root = realpathSync.native(await mkdtemp(join(tmpdir(), "ue-link-")));
const project = join(root, "Example", "Example.uproject");
await mkdir(join(root, "Example", "Content"), { recursive: true });
await writeFile(project, "{}");

const ids = new Map<string, string>();
const mask = (s: string) => {
  let out = s;
  for (const p of [root, root.replaceAll("\\", "/")]) out = out.replaceAll(p, "ROOT");
  if (out.includes("ROOT")) out = out.replaceAll("\\", "/");
  return out
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => ids.get(id) ?? (ids.set(id, `ID${ids.size + 1}`), ids.get(id)!))
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "NOW");
};
const clean = (v: unknown, key = ""): unknown =>
  typeof v === "string" ? mask(v) : typeof v === "number" && /At$|^at$/.test(key) && v > 0 ? "NOW" : Array.isArray(v) ? v.map((x) => clean(x)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x, k)])) : v;

const server = new WebSocketServer({ host: "127.0.0.1", port: 0 });
await once(server, "listening");
const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;

/** What happened since the last step, in order. */
let log: unknown[] = [];
const quiet = async () => {
  for (let seen = -1; seen !== log.length; ) {
    seen = log.length;
    await new Promise((r) => setTimeout(r, 250));
  }
};
const step = async (into: Obj, name: string, fn: () => unknown) => {
  log = [];
  let said: unknown;
  try {
    said = (await fn()) ?? null;
  } catch (e) {
    said = { refused: (e as Error).message };
  }
  await quiet();
  // The editor's side of a closing connection and the bridge's "disconnected" happen at the same moment, and which is
  // seen first depends on the system (Windows: the editor's). Recorded with the bridge's first.
  for (let i = 1; i < log.length; i++) {
    const [a, b] = [log[i - 1] as Obj, log[i] as Obj];
    if (b.event === "disconnected" && Object.keys(a)[0]!.startsWith("closed ")) [log[i - 1], log[i]] = [b, a];
  }
  into[name] = clean({ said, log });
};

const graph = (path: string, nodes: unknown[] = []) => ({ path, name: path.split("/").pop(), parent: "Actor", variables: [], graphs: [{ name: "EventGraph", nodes }] });

/** How the fake editor answers a command: a result, `{ refuse }`, `"silent"`, `"close"` (no answer) or `"quit"` (answers, then closes). */
type Answers = Record<string, unknown>;
/** A fake editor on its own connection, given to the bridge. */
async function editor(bridge: UnrealBridge, label: string, answers: Answers = {}) {
  const accepted = once(server, "connection") as Promise<[WebSocket]>;
  const socket = new WebSocket(url);
  const [theirs] = await accepted;
  bridge.attach(theirs as never);
  await once(socket, "open").catch(() => undefined);
  socket.on("message", (data) => {
    const m = JSON.parse(String(data)) as { id: string; cmd: string; path?: string };
    log.push({ [`to ${label}`]: m });
    const a = m.cmd in answers ? answers[m.cmd] : m.cmd === "list" ? { blueprints: [{ path: "/Game/BP_Example", name: "BP_Example" }] } : m.cmd === "graph" ? graph(m.path!) : {};
    if (a === "silent") return;
    if (a === "close") return socket.close();
    if (a === "quit") return socket.send(JSON.stringify({ id: m.id, ok: true, result: {} }), () => setTimeout(() => socket.close(), 50));
    const refuse = (a as { refuse?: string }).refuse;
    socket.send(JSON.stringify(refuse === undefined ? { id: m.id, ok: true, result: a } : { id: m.id, ok: false, ...(refuse ? { error: refuse } : {}) }));
  });
  socket.on("close", () => log.push({ [`closed ${label}`]: true }));
  const say = async (v: unknown) => {
    socket.send(typeof v === "string" ? v : JSON.stringify(v));
    await new Promise((r) => setTimeout(r, 300));
  };
  return { socket, say, answers };
}
const hello = (over: Obj = {}) => ({ event: "hello", project: "Example", engine: "5.8", bridge: "0.1.33", projectFile: project, ...over });
const bridgeIn = (dir: string) => {
  const b = new UnrealBridge(dir);
  b.on((e) => log.push({ event: e, ...(e === "play" ? { playing: b.playing } : {}) }));
  b.onSync = (r) => void log.push({ report: r });
  b.beforeSync = async (x) => void log.push({ checkpoint: x });
  b.scheduleSync = () => void log.push({ scheduled: true });
  return b;
};
const queue = async (b: UnrealBridge) => (await b.queue()).map(({ baseSig: _sig, ...q }) => q);

// --- the link -------------------------------------------------------------------------------------------------------

const link: Obj = { t: "link" };
{
  const b = bridgeIn(join(root, "link"));
  await step(link, "notConnected", () => b.request("level_move", {}));
  let first!: Awaited<ReturnType<typeof editor>>;
  await step(link, "attachedWithoutHello", async () => {
    first = await editor(b, "first");
    await first.say("not json");
    await first.say({ id: "nobody", ok: true });
    return { connected: b.connected, request: await b.request("level_move", {}).catch((e: Error) => e.message) };
  });
  await step(link, "hello", async () => {
    await first.say(hello({ pid: -1, projectFile: join(root, "Example", "Missing.uproject") }));
    return { connected: b.connected, status: await b.status() };
  });
  await step(link, "helloWithProject", async () => {
    await first.say(hello());
    return { status: await b.status(), last: await readFile(join(root, "link", "last.json"), "utf8").then(JSON.parse) };
  });
  await step(link, "answer", async () => ((first.answers.level_move = { moved: 1 }), b.request("level_move", { path: "/Game/L", moves: [] })));
  await step(link, "refusedWithWords", async () => ((first.answers.level_move = { refuse: "no such actor" }), b.request("level_move")));
  await step(link, "refusedWithout", async () => ((first.answers.level_move = { refuse: "" }), b.request("level_move")));
  await step(link, "noAnswerInTime", async () => ((first.answers.level_move = "silent"), b.request("level_move", {}, 100)));
  await step(link, "play", async () => {
    await first.say({ event: "play", on: true });
    await first.say({ event: "play" });
  });
  await step(link, "changed", () => first.say({ event: "changed" }));
  let second!: Awaited<ReturnType<typeof editor>>;
  await step(link, "secondEditorReplaces", async () => {
    const waiting = b.request("level_move").catch((e: Error) => e.message);
    await new Promise((r) => setTimeout(r, 50));
    second = await editor(b, "second");
    await first.say({ event: "play", on: true });
    await second.say(hello({ project: "Other", projectFile: undefined }));
    return { connected: b.connected, playing: b.playing, project: await b.project(), waiting: await Promise.race([waiting, new Promise((r) => setTimeout(() => r("still waiting"), 100))]) };
  });
  await step(link, "disconnectWhileWaiting", async () => ((second.answers.level_move = "close"), b.request("level_move")));
  await step(link, "afterDisconnect", async () => ({ connected: b.connected, project: await b.project() }));
}

// --- changes made with the editor closed ----------------------------------------------------------------------------

const queued: Obj = { t: "queued" };
{
  const dir = join(root, "queued");
  const b = bridgeIn(dir);
  const first = await editor(b, "first");
  await first.say(hello());
  await quiet();
  first.socket.close();
  await quiet();
  await step(queued, "added", async () => {
    await b.remember("/Game/BP_Example", graph("/Game/BP_Example") as never);
    await b.remember("/Game/BP_Clash", graph("/Game/BP_Clash") as never);
    await b.enqueue({ project: "Example", path: "/Game/BP_New", graph: "EventGraph", ops: [], kind: "create", parent: "Pawn" });
    await b.enqueue({ project: "Example", path: "/Game/BP_Example", graph: "EventGraph", ops: [{ op: "remove", id: "a" }], request: "first" });
    await b.enqueue({ project: "Example", path: "/Game/BP_Example", graph: "EventGraph", ops: [{ op: "remove", id: "b" }], request: "second" });
    await b.enqueue({ project: "Example", path: "/Game/BP_Clash", graph: "EventGraph", ops: [{ op: "remove", id: "c" }], request: "clashes" });
    await b.enqueue({ project: "Another", path: "/Game/BP_Example", graph: "EventGraph", ops: [] });
    // Saved in Unreal after the change was made here.
    const asset = join(root, "Example", "Content", "BP_Clash.uasset");
    await writeFile(asset, "x");
    const later = new Date(Date.now() + 3_600_000);
    await utimes(asset, later, later);
    return queue(b);
  });
  let second!: Awaited<ReturnType<typeof editor>>;
  await step(queued, "connectsAndRefuses", async () => {
    second = await editor(b, "second", { apply: { refuse: "made-up" } });
    await second.say(hello());
    await quiet();
    return queue(b);
  });
  await step(queued, "syncAgain", async () => {
    delete second.answers.apply;
    second.answers.compile = { ok: true, messages: [] };
    await b.syncNow();
    return queue(b);
  });
  const clash = (await b.queue()).find((q) => q.path === "/Game/BP_Clash")!;
  await step(queued, "keepMine", async () => ({ found: await b.decide(clash.id, "mine"), queue: await queue(b) }));
  await step(queued, "syncMine", async () => (await b.syncNow(), queue(b)));
  second.socket.close();
  await quiet();
}

// --- closing the editor ---------------------------------------------------------------------------------------------

const close: Obj = { t: "close" };
{
  const b = bridgeIn(join(root, "close"));
  await step(close, "notOpen", () => b.closeEditor(true));
  const e = await editor(b, "editor", { close_editor: { refuse: "Unknown command close_editor" }, quit_for_update: { ok: false } });
  await e.say(hello());
  await quiet();
  await step(close, "olderPlugin", () => b.closeEditor(true));
  await step(close, "refused", async () => ((e.answers.close_editor = { refuse: "made-up" }), b.closeEditor(true)));
  await step(close, "updateCancelled", () => b.closeForUpdate(2000));
  await step(close, "closesWithoutAnswer", async () => ((e.answers.close_editor = "close"), b.closeEditor(false)));
  const again = await editor(b, "again", { close_editor: "quit" });
  await again.say(hello());
  await quiet();
  await step(close, "answersAndCloses", () => b.closeEditor(false));
}

server.close();
writeGolden("unreal-link", [link, queued, close]);
await rm(root, { recursive: true, force: true, maxRetries: 5 });
process.exit(0);
