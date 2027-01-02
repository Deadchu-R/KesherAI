import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type { Conversation } from "@kesher/shared";
import { HostedTurns } from "./hosted-turns.js";

const TOKEN = "test-token-0123456789";

/** The app's chat routes with the switch in front, and a kesherd that answers as told. */
async function setup(o: { ready?: boolean; owner?: string; hooks?: number; kept?: string; chat?: Partial<Conversation>; sessions?: boolean; message?: number; running?: boolean; left?: boolean; view?: () => object; keep?: unknown[] } = {}) {
  const calls: Array<{ call: string; headers: Record<string, string> }> = [];
  let owner = o.left ? "kesherd" : "app";
  const config = { numberMatchAsk: true, blockHighRiskPhone: true, kesherd: { enabled: true, owners: { turns: o.owner ?? "kesherd" } as Record<string, string>, url: "http://127.0.0.1:9", sessions: o.sessions ?? false } };
  const chat = { id: "c1", modelId: "cloud/m", mode: "ask", kind: "chat", workspace: "/made up", ...o.chat } as Conversation;
  const kept: unknown[] = [];
  const switched = new HostedTurns({
    ...(o.keep ? { keep: async (keep: unknown[]) => void kept.push(...keep), cleanWeb: (web: unknown) => web } : {}),
    config,
    dataDir: "made-up",
    ready: o.ready ?? true,
    link: () => ({ target: async () => ({ url: "http://127.0.0.1:9", token: TOKEN }), stop: () => undefined }),
    hookCount: () => o.hooks ?? 0,
    chat: async () => chat,
    leave: () => o.kept,
    pollMs: [1, 1],
    fetch: async (input, init) => {
      const url = new URL(String(input));
      calls.push({ call: `${init?.method ?? "GET"} ${url.pathname}${init?.body ? ` ${String(init.body)}` : ""}`, headers: init?.headers as Record<string, string> });
      if (url.pathname === "/api/turns/owner") {
        if (init?.body) owner = (JSON.parse(String(init.body)) as { owner: string }).owner;
        return new Response(JSON.stringify({ owner, closed: [] }));
      }
      if (o.view && (init?.method ?? "GET") === "GET") return new Response(JSON.stringify(o.view()));
      if (url.pathname.includes("/approvals/")) return new Response(JSON.stringify({ ok: true, ...(o.keep ? { keep: o.keep } : {}) }));
      return new Response(JSON.stringify(o.running ? { ok: true, status: "running" } : { ok: true }), { status: o.message ?? 200 });
    },
  });
  const app = Fastify();
  switched.install(app);
  const ran: string[] = [];
  const own = async (request: { method: string; routeOptions: { url?: string } }) => {
    ran.push(`${request.method} ${request.routeOptions.url}`);
    return { app: true };
  };
  app.post("/api/conversations/:id/messages", own);
  app.post("/api/conversations/:id/stop", own);
  app.post("/api/conversations/:id/approvals/:requestId", own);
  app.get("/api/conversations/:id/approvals/:requestId/match", own);
  app.post("/api/conversations/:id/answers/:questionId", own);
  app.patch("/api/conversations/:id", own);
  app.get("/api/conversations/:id/commands", own);
  app.get("/api/conversations/:id/commands/:cid/output", own);
  app.post("/api/conversations/:id/commands/:cid/stop", own);
  app.get("/api/conversations/:id", own);
  await switched.start();
  const send = (url: string, payload: object = { text: " hi " }, method: "POST" | "PATCH" | "GET" = "POST", headers: Record<string, string> = {}) => app.inject({ method, url, headers, ...(method === "GET" ? {} : { payload }) });
  return { switched, calls, ran, kept, send, config, lose: () => (owner = "app") };
}

const asked = (calls: Array<{ call: string }>) => calls.map((c) => c.call);

test("hosted turns: nothing changes while the group is not ready or not chosen", async () => {
  for (const o of [{ ready: false }, { owner: "app" }]) {
    const s = await setup(o);
    assert.deepEqual((await s.send("/api/conversations/c1/messages")).json(), { app: true });
    assert.equal(s.switched.holds, false);
    assert.ok(!asked(s.calls).some((c) => c.includes("kesherd") || c.includes("/chats/")), asked(s.calls).join());
  }
});

test("hosted turns: a message and Stop are kesherd's, and the app runs nothing of the chat", async () => {
  const s = await setup();
  assert.equal(s.switched.holds, true);
  assert.deepEqual((await s.send("/api/conversations/c1/messages")).json(), { ok: true });
  assert.deepEqual((await s.send("/api/conversations/c1/stop", { after: "clear", more: 1 })).json(), { ok: true });
  const posts = s.calls.filter((c) => c.call.startsWith("POST /api/turns/chats/"));
  assert.deepEqual(asked(posts), ['POST /api/turns/chats/c1/messages {"text":"hi"}', 'POST /api/turns/chats/c1/stop {"after":"clear"}']);
  assert.equal(posts[0]!.headers["x-kesher-clear"], encodeURIComponent("hooks,guard,gate"));
  assert.equal(posts[0]!.headers["x-kesher-folder"], encodeURIComponent("/made up"));
  for (const [url, method] of [["/api/conversations/c1/approvals/a1", "POST"], ["/api/conversations/c1", "PATCH"]] as const) {
    assert.equal((await s.send(url, { decision: "always" }, method)).statusCode, 409);
  }
  assert.deepEqual(s.ran, []);
  assert.deepEqual((await s.send("/api/conversations/c1", {}, "GET")).json(), { app: true });
});

test("hosted turns: a chat with hooks, limits or what kesherd lacks is not sent", async () => {
  for (const o of [{ hooks: 1 }, { kept: "This chat has a task's limits." }, { sessions: true }, { chat: { personaId: "p" } }, { chat: { toolsOff: ["files"] } }, { chat: { modelId: "agent/claude" } }, { chat: { run: { status: "working" } as Conversation["run"] } }, { chat: { goal: { text: "g" } as Conversation["goal"] } }, { chat: { auto: true } }]) {
    const s = await setup(o);
    assert.equal((await s.send("/api/conversations/c1/messages")).statusCode, 409, JSON.stringify(o));
    assert.deepEqual([s.ran, asked(s.calls).filter((c) => c.includes("/chats/"))], [[], []], JSON.stringify(o));
  }
});

test("hosted turns: Stop passes whatever became of the chat, and a hook switched on mid-run stops the run", async () => {
  const o = { hooks: 0, running: true };
  const s = await setup(o);
  await s.send("/api/conversations/c1/messages", { text: "hi", steer: true });
  assert.ok(asked(s.calls).includes('POST /api/turns/chats/c1/messages {"text":"hi"}'), "nothing joins a running turn");
  o.hooks = 1;
  const stop = 'POST /api/turns/chats/c1/stop {"after":"clear"}';
  for (let i = 0; i < 200 && !asked(s.calls).includes(stop); i++) await new Promise((done) => setTimeout(done, 5));
  assert.ok(asked(s.calls).includes(stop), asked(s.calls).join());
  assert.equal((await s.send("/api/conversations/c1/stop", {})).statusCode, 200);
  assert.deepEqual(s.ran, []);
  await s.switched.giveBack();
});

test("hosted turns: a lock left by an earlier app is given back before it is taken", async () => {
  const s = await setup({ left: true });
  assert.deepEqual(asked(s.calls), ["GET /api/turns/owner", 'POST /api/turns/owner {"owner":"app"}', 'POST /api/turns/owner {"owner":"kesherd"}']);
});

test("hosted turns: the turns go back to the app when the settings say so, or kesherd no longer has them", async () => {
  const off = await setup();
  off.config.kesherd.owners = {};
  assert.deepEqual((await off.send("/api/conversations/c1/messages")).json(), { app: true });
  assert.equal(asked(off.calls).at(-1), 'POST /api/turns/owner {"owner":"app"}');
  assert.equal(off.switched.holds, false);

  const declined = await setup({ message: 503 });
  assert.equal((await declined.send("/api/conversations/c1/messages")).statusCode, 409, "kesherd still has the turns");
  declined.lose();
  assert.deepEqual((await declined.send("/api/conversations/c1/messages")).json(), { app: true });

  const failed = await setup({ message: 500 });
  assert.equal((await failed.send("/api/conversations/c1/messages")).statusCode, 500);
  assert.deepEqual(failed.ran, []);
});

test("hosted turns: a yes and an answer are checked again, a no always passes, and nothing is kept for good", async () => {
  const o = { hooks: 0 };
  const s = await setup(o);
  await s.send("/api/conversations/c1/messages");
  for (const [body, status] of [[{ decision: "always" }, 409], [{ decision: "allow", grant: "day" }, 409], [{ decision: "allow", edit: "x" }, 400]] as const) {
    assert.equal((await s.send("/api/conversations/c1/approvals/a1", body)).statusCode, status, JSON.stringify(body));
  }
  const cards = () => s.calls.filter((c) => /\/(approvals|answers)\//.test(c.call));
  assert.deepEqual(cards(), []);
  assert.equal((await s.send("/api/conversations/c1/approvals/a1", { decision: "allow", more: 1 })).statusCode, 200);
  assert.equal((await s.send("/api/conversations/c1/answers/q1", { text: "blue" })).statusCode, 200);
  assert.deepEqual(asked(cards()), [
    'POST /api/turns/chats/c1/approvals/a1 {"decision":"allow","local":true,"facts":{"numberMatch":true,"blockHighRiskPhone":true}}',
    'POST /api/turns/chats/c1/answers/q1 {"text":"blue"}',
  ]);
  assert.ok(cards().every((c) => c.headers["x-kesher-clear"] === encodeURIComponent("hooks,guard,gate")));
  o.hooks = 1;
  assert.equal((await s.send("/api/conversations/c1/approvals/a1", { decision: "allow" })).statusCode, 409);
  assert.equal((await s.send("/api/conversations/c1/answers/q1", { text: "blue" })).statusCode, 409);
  assert.equal(cards().length, 2);
  assert.equal((await s.send("/api/conversations/c1/approvals/a1", { decision: "deny" })).statusCode, 200);
  assert.equal(cards().at(-1)!.headers["x-kesher-clear"], undefined);
  assert.equal((await s.send("/api/conversations/c1/approvals/a1/match", {}, "GET")).statusCode, 200);
  assert.ok(asked(s.calls).includes("GET /api/turns/chats/c1/approvals/a1/match"));
  assert.deepEqual(s.ran, []);
  // Another device (through a tunnel): kesherd is told so, whatever the body says.
  o.hooks = 0;
  const away = { "x-forwarded-for": "203.0.113.5" };
  await s.send("/api/conversations/c1/approvals/a1", { decision: "allow", local: true, facts: { blockHighRiskPhone: false } }, "POST", away);
  assert.equal(asked(cards()).at(-1), 'POST /api/turns/chats/c1/approvals/a1 {"decision":"allow","local":false,"facts":{"numberMatch":true,"blockHighRiskPhone":true}}');
  await s.switched.giveBack();
});

const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((next) => setTimeout(next, 5));
  assert.ok(done());
};

test("hosted turns: Always and a grant are checked like a yes, and the app saves what kesherd names", async () => {
  const o = { hooks: 0, keep: [{ rule: { tool: "run_command", scope: "conversation" } }] };
  const s = await setup(o);
  await s.send("/api/conversations/c1/messages");
  const answer = await s.send("/api/conversations/c1/approvals/a1", { decision: "always", scope: "conversation", minutes: 60, command: "echo", more: 1 });
  assert.deepEqual(answer.json(), { ok: true });
  assert.deepEqual(s.kept, o.keep);
  const sent = s.calls.filter((c) => c.call.includes("/approvals/a1"));
  assert.match(sent[0]!.call, /"decision":"always","scope":"conversation","minutes":60,"command":"echo","local":true/);
  assert.equal(sent[0]!.headers["x-kesher-clear"], encodeURIComponent("hooks,guard,gate"));
  o.hooks = 1;
  assert.equal((await s.send("/api/conversations/c1/approvals/a1", { decision: "always" })).statusCode, 409);
  assert.equal((await s.send("/api/conversations/c1/approvals/a1", { decision: "allow", grant: "chat" })).statusCode, 409);
  assert.equal(s.kept.length, 1);
  await s.switched.giveBack();
});

test("hosted turns: the mode and web settings change in kesherd; a looser mode is checked first", async () => {
  const o = { hooks: 0, keep: [] };
  const s = await setup(o);
  const patch = (body: object) => s.send("/api/conversations/c1", body, "PATCH");
  assert.equal((await patch({ mode: "auto" })).statusCode, 200);
  assert.equal((await patch({ web: { depth: "deep" } })).statusCode, 200);
  assert.equal((await patch({ mode: "auto", title: "x" })).statusCode, 409);
  assert.equal((await patch({ mode: "all" })).statusCode, 400);
  o.hooks = 1;
  assert.equal((await patch({ mode: "auto-edit" })).statusCode, 409);
  assert.equal((await patch({ mode: "plan" })).statusCode, 200, "a stricter mode needs no check");
  assert.deepEqual(asked(s.calls.filter((c) => c.call.includes("/settings"))), [
    'POST /api/turns/chats/c1/settings {"mode":"auto"}',
    'POST /api/turns/chats/c1/settings {"web":{"depth":"deep"}}',
    'POST /api/turns/chats/c1/settings {"mode":"plan"}',
  ]);
  assert.deepEqual(s.ran, []);
  await s.switched.giveBack();
});

test("hosted turns: a call that waits for a pass gets the checks of a message, and an ended command a turn", async () => {
  let view: object = { status: "running", pendingPasses: ["p1"] };
  const s = await setup({ view: () => view });
  await s.send("/api/conversations/c1/messages");
  const yes = 'POST /api/turns/chats/c1/passes/p1 {"ok":true}';
  await until(() => asked(s.calls).includes(yes));
  assert.equal(s.calls.find((c) => c.call === yes)!.headers["x-kesher-clear"], encodeURIComponent("hooks,guard,gate"));
  view = { status: "idle", commandsRunning: true };
  await new Promise((done) => setTimeout(done, 30));
  assert.ok(!asked(s.calls).some((c) => c.includes("/wake")));
  view = { status: "idle", commandsEnded: true };
  await until(() => asked(s.calls).includes("POST /api/turns/chats/c1/wake {}"));
  view = { status: "idle" };
  for (const [url, method, call] of [
    ["/api/conversations/c1/commands", "GET", "GET /api/turns/chats/c1/commands"],
    ["/api/conversations/c1/commands/ab12/output?tail=5", "GET", "GET /api/turns/chats/c1/commands/ab12/output"],
    ["/api/conversations/c1/commands/ab12/stop", "POST", "POST /api/turns/chats/c1/commands/ab12/stop {}"],
  ] as const) {
    await s.send(url, {}, method);
    assert.ok(asked(s.calls).includes(call), `${url}: ${asked(s.calls).slice(-3).join()}`);
  }
  assert.deepEqual(s.ran, []);
  await s.switched.giveBack();
});
