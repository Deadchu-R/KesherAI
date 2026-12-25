/**
 * Golden lines for kesherd's chat routes (port/library_chats.rs, port/library_import.rs): a real app answers requests
 * over made-up chats, and each line holds the request, the answer and the chat files the request changed; `cargo test`
 * does the same through `ChatStore` on its own folder.
 */
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import type { ProviderFactory } from "@kesher/providers";
import { readExport } from "../../../packages/core/src/chat-import.js";
import { createKesherServer } from "../../../packages/core/src/server.js";
import { writeGolden } from "../golden.mjs";

const quiet: ProviderFactory = {
  type: "quiet",
  displayName: "Quiet",
  categories: ["chat"],
  create: (config) => ({
    id: config.id,
    name: "Quiet",
    location: "local",
    capabilities: { chat: true, tools: true },
    checkHealth: async () => true,
    listModels: async () => [{ id: `${config.id}/m`, providerId: config.id, providerModelId: "m", name: "m", category: "chat", location: "local" }],
    chatWithTools: async () => ({ text: "ok", toolCalls: [] }),
  }),
};

const dataDir = await mkdtemp(join(tmpdir(), "kesher-golden-"));
const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
server.services.registry.registerFactory(quiet);
const app = server.app;
await app.inject({ method: "POST", url: "/api/providers", payload: { id: "quiet", type: "quiet" } });
await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "quiet/m" } } });

const folder = join(server.services.paths.library, "conversations");
const files = async () => {
  const out = new Map<string, string>();
  for (const name of (await readdir(folder).catch(() => [] as string[])).sort()) {
    if (!name.endsWith(".json")) continue;
    const bytes = await readFile(join(folder, name));
    out.set(name.slice(0, -5), (bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes).toString("utf8"));
  }
  return out;
};

const cases: unknown[] = [];
let before = await files();
/** Asks the app and writes down the answer and what changed on disk. */
const ask = async (method: "GET" | "POST" | "PATCH" | "DELETE", url: string, body?: unknown, extra: Record<string, unknown> = {}) => {
  // Equal times would leave the list's order to chance.
  await new Promise((r) => setTimeout(r, 4));
  const at = Date.now();
  const res = await app.inject({ method, url, ...(body === undefined ? {} : { payload: body as object }) });
  const after = await files();
  const written = [...after].filter(([id, text]) => before.get(id) !== text).map(([id, text]) => ({ id, text }));
  const removed = [...before.keys()].filter((id) => !after.has(id));
  before = after;
  cases.push({ method, url, ...(body === undefined ? {} : { body }), at, status: res.statusCode, out: res.body, written, removed, ...extra });
  return res;
};

// Imports: a phone chat (twice: the second is skipped), a grown copy, and an export with two branches.
const phone = (id: string, title: unknown, n: number) => ({ id, title, messages: [{ role: "user", content: "שלום 😀" }, { role: "user", content: "and more" }, { role: "system", content: "x" }, { role: "assistant", content: "  " }, { role: "assistant", content: "hi\nthere" }].slice(0, n) });
await ask("POST", "/api/import/phone-chat", phone("p1", "  טיול  ", 5));
await ask("POST", "/api/import/phone-chat", phone("p1", "  טיול  ", 5));
await ask("POST", "/api/import/phone-chat", phone("p1", "", 2));
await ask("POST", "/api/import/phone-chat", { id: "p2", messages: [{ role: "system", content: "x" }] });
const node = (id: string, parent: string | null, role: string, text: string, children: string[], t: number) => ({ id, parent, children, message: { id, author: { role }, create_time: t, content: { content_type: "text", parts: [text] } } });
const data = [
  {
    conversation_id: "gpt-1",
    title: "A title long enough to be cut ".repeat(6),
    create_time: 1_700_000_000,
    current_node: "c",
    mapping: {
      a: node("a", null, "user", "question", ["b", "c"], 1_700_000_001),
      b: node("b", "a", "assistant", "first answer", [], 1_700_000_002),
      c: node("c", "a", "assistant", "second answer", [], 1_700_000_003),
    },
  },
];
await ask("POST", "/api/import/chats", { data }, { chats: readExport(data, "day").chats });

const ids = async () => ((await app.inject({ method: "GET", url: "/api/conversations" })).json() as Array<{ id: string }>).map((c) => c.id);
const [newest, second, third] = (await ids()) as [string, string, string];

// What HTTP cannot make here: finished runs, and a test chat old enough for the default cleanup.
const seed = async (id: string, day: number, extra: Record<string, unknown>) => {
  const chat = { id, projectId: "p1", title: id, kind: "chat", modelId: "quiet/m", mode: "auto-edit", messages: [], events: [], createdAt: "2020-01-01T00:00:00.000Z", updatedAt: `2020-01-0${day}T00:00:00.000Z`, ...extra };
  await server.services.library.applyRemote("conversations", chat as never);
  before = await files();
  cases.push({ method: "SEED", text: before.get(id) });
};
await seed("run-1", 4, { run: { id: "r1" } });
await seed("run-2", 3, { run: { id: "r2" }, archived: true });
await seed("old-test", 2, { test: true });

// Changes to one chat.
const patch = (id: string, body: unknown) => ask("PATCH", `/api/conversations/${id}`, body);
await patch(newest, { title: "שם חדש", pinned: true });
await patch(newest, { pinned: false, archived: true, test: true });
await patch(newest, { archived: false, mode: "ask", projectId: null });
await patch(newest, { thinking: "high", debate: "on", runOn: "device-abc", auto: true });
await patch(newest, { gate: true });
await patch(newest, { auto: false, thinking: null, debate: null, runOn: null });
await patch(second, { toolsOff: ["web", "mcp:x", "web"], bar: { "a/b": true, "bad key": true, n: 1 }, web: { only: ["https://www.Example.org/a", "no"], never: "a.com, b.co  c", depth: "deep", tor: false } });
await patch(second, { web: {}, bar: {}, toolsOff: [], test: true, nothing: 1 });
await patch(third, { test: true, group: ["p-a"], team: [{ modelId: "quiet/m", role: "planner" }] });
for (const bad of [{ mode: "no" }, { team: [{ role: "planner" }] }, { group: [1] }, { toolsOff: ["a b"] }, { thinking: "max" }, { debate: "x" }, { runOn: "there" }, { archived: 1 }, { test: "yes" }, { pinned: 0 }, { auto: "on" }, { gate: "on" }, { title: null }]) await patch(newest, bad);

// The lists and counts.
for (const url of ["/api/conversations", "/api/conversations?test=1", "/api/conversations?runs=1", "/api/conversations?runs=only", "/api/conversations?runs=only&limit=1", "/api/conversations?runs=only&limit=0", "/api/conversations?runs=only&limit=x", "/api/conversations?limit=x", "/api/conversations?projectId=none", "/api/conversations?projectId=p9"]) await ask("GET", url);
await ask("GET", "/api/import/chats/counts");

// Removals.
await ask("POST", "/api/conversations/cleanup-tests", { olderThanHours: -3 });
await ask("POST", "/api/conversations/cleanup-tests", { olderThanHours: "1" });
await patch(second, { pinned: true });
await ask("POST", "/api/conversations/cleanup-tests", {});
await ask("DELETE", "/api/import/chats?source=nope");
await ask("DELETE", "/api/import/chats?source=chatgpt");
await ask("POST", "/api/conversations/cleanup-tests", { olderThanHours: 0 });
await ask("GET", "/api/import/chats/counts");

await app.close();
await rm(dataDir, { recursive: true, force: true });
writeGolden("library-crud-replay", cases);
process.exit(0);
