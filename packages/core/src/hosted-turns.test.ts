import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type { Conversation } from "@kesher/shared";
import { HostedTurns } from "./hosted-turns.js";

const TOKEN = "test-token-0123456789";

/** The app's chat routes with the switch in front, and a kesherd that answers as told. */
async function setup(o: { ready?: boolean; owner?: string; hooks?: number; kept?: string; chat?: Partial<Conversation>; sessions?: boolean; message?: number; running?: boolean; left?: boolean; busy?: boolean } = {}) {
  const calls: Array<{ call: string; headers: Record<string, string> }> = [];
  let owner = o.left ? "kesherd" : "app";
  const config = { numberMatchAsk: true, blockHighRiskPhone: true, kesherd: { enabled: true, owners: { turns: o.owner ?? "kesherd" } as Record<string, string>, url: "http://127.0.0.1:9", sessions: o.sessions ?? false } };
  const chat = { id: "c1", modelId: "cloud/m", mode: "ask", kind: "chat", workspace: "/made up", ...o.chat } as Conversation;
  const switched = new HostedTurns({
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
      if (url.pathname.endsWith("/release") && o.busy) return new Response("{}", { status: 409 });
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
  for (const path of ["retry", "compact", "goal", "undo"]) app.post(`/api/conversations/:id/${path}`, own);
  app.patch("/api/conversations/:id/queue/:qid", own);
  app.post("/api/conversations/:id/queue/:qid/now", own);
  app.post("/api/conversations/:id/messages", own);
  app.post("/api/conversations/:id/stop", own);
  app.post("/api/conversations/:id/approvals/:requestId", own);
  app.get("/api/conversations/:id/approvals/:requestId/match", own);
  app.post("/api/conversations/:id/answers/:questionId", own);
  app.patch("/api/conversations/:id", own);
  app.get("/api/conversations/:id", own);
  await switched.start();
  const send = (url: string, payload: object = { text: " hi " }, method: "POST" | "PATCH" | "GET" = "POST", headers: Record<string, string> = {}) => app.inject({ method, url, headers, ...(method === "GET" ? {} : { payload }) });
  return { switched, calls, ran, send, config, lose: () => (owner = "app") };
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 400 && !done(); i++) await new Promise((r) => setTimeout(r, 5));
  assert.ok(done());
};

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
  const posts = s.calls.filter((c) => c.call.startsWith("POST /api/turns/chats/") && !c.call.includes("/release"));
  assert.deepEqual(asked(posts), ['POST /api/turns/chats/c1/messages {"text":"hi"}', 'POST /api/turns/chats/c1/stop {"after":"clear"}']);
  assert.equal(posts[0]!.headers["x-kesher-clear"], encodeURIComponent("hooks,guard,gate"));
  assert.equal(posts[0]!.headers["x-kesher-folder"], encodeURIComponent("/made up"));
  for (const [url, method] of [["/api/conversations/c1/approvals/a1", "POST"], ["/api/conversations/c1", "PATCH"]] as const) {
    assert.equal((await s.send(url, { decision: "always" }, method)).statusCode, 409);
  }
  assert.deepEqual(s.ran, []);
  assert.deepEqual((await s.send("/api/conversations/c1", {}, "GET")).json(), { app: true });
});

const ran = (calls: Array<{ call: string }>) => asked(calls).filter((c) => c.includes("/chats/") && !c.includes("/release"));

test("hosted turns: a chat with hooks or what kesherd lacks is not sent", async () => {
  for (const o of [{ hooks: 1 }, { sessions: true }, { chat: { personaId: "p" } }, { chat: { toolsOff: ["files"] } }, { chat: { modelId: "agent/claude" } }, { chat: { auto: true } }]) {
    const s = await setup(o);
    assert.equal((await s.send("/api/conversations/c1/messages")).statusCode, 409, JSON.stringify(o));
    assert.deepEqual([s.ran, ran(s.calls)], [[], []], JSON.stringify(o));
  }
});

test("hosted turns: a chat the app holds, a task's and a goal's are run by the app", async () => {
  for (const o of [{ kept: "This chat has a task's limits." }, { chat: { run: { status: "working" } as Conversation["run"] } }, { chat: { goal: { text: "g" } as Conversation["goal"] } }]) {
    const s = await setup(o);
    for (const url of ["/api/conversations/c1/messages", "/api/conversations/c1/stop", "/api/conversations/c1/approvals/a1"]) {
      assert.deepEqual((await s.send(url, { text: "hi", decision: "allow" })).json(), { app: true }, `${url} ${JSON.stringify(o)}`);
    }
    assert.deepEqual(ran(s.calls), [], JSON.stringify(o));
  }
});

test("hosted turns: messages wait here while kesherd answers, and each is checked when it goes", async () => {
  const o = { hooks: 0, running: true };
  const s = await setup(o);
  await s.send("/api/conversations/c1/messages", { text: "one" });
  assert.deepEqual((await s.send("/api/conversations/c1/messages", { text: "two" })).json(), { ok: true, queued: 1 });
  assert.deepEqual((await s.send("/api/conversations/c1/messages", { text: "three" })).json(), { ok: true, queued: 2 });
  const [first, second] = s.switched.waitingIn("c1").list;
  assert.equal((await s.send(`/api/conversations/c1/queue/${second!.id}/now`, {})).statusCode, 200);
  assert.equal((await s.send(`/api/conversations/c1/queue/${first!.id}`, { text: "2" }, "PATCH")).statusCode, 200);
  assert.deepEqual(s.switched.waitingIn("c1").list.map((x) => x.text), ["three", "2"]);
  assert.equal((await s.send("/api/conversations/c1/queue/nothing", { text: "x" }, "PATCH")).statusCode, 404);
  const messages = () => asked(s.calls).filter((c) => c.startsWith("POST /api/turns/chats/c1/messages"));
  assert.equal(messages().length, 1);
  o.running = false;
  await until(() => messages().length === 3);
  assert.deepEqual(messages().slice(1), ['POST /api/turns/chats/c1/messages {"text":"three"}', 'POST /api/turns/chats/c1/messages {"text":"2"}']);
  assert.deepEqual(s.ran, []);
  await s.switched.giveBack();
});

test("hosted turns: an own turn of the app runs now, or after kesherd's answer", async () => {
  const o = { hooks: 0, running: false, busy: false };
  const s = await setup(o);
  let runs = 0;
  const later = async () => void runs++;
  assert.equal(await s.switched.away("c1", "go", later), false);
  assert.ok(asked(s.calls).includes("POST /api/turns/chats/c1/release {}"));
  await s.send("/api/conversations/c1/messages", { text: "one" });
  Object.assign(o, { running: true, busy: true });
  assert.equal(await s.switched.away("c1", "go", later), true);
  assert.equal(runs, 0);
  Object.assign(o, { running: false, busy: false });
  await until(() => runs === 1);
  assert.equal(s.switched.waitingIn("c1").list.length, 0);
  await s.switched.giveBack();
});

test("hosted turns: retry is kesherd's; compact, undo and a goal get the chat back first", async () => {
  const s = await setup();
  assert.deepEqual((await s.send("/api/conversations/c1/retry", {})).json(), { ok: true });
  const retry = s.calls.find((c) => c.call.startsWith("POST /api/turns/chats/c1/retry"))!;
  assert.equal(retry.headers["x-kesher-clear"], encodeURIComponent("hooks,guard,gate"));
  assert.deepEqual((await s.send("/api/conversations/c1/compact", {})).json(), { app: true });
  assert.equal(asked(s.calls).at(-1), "POST /api/turns/chats/c1/release {}");
  assert.deepEqual((await s.send("/api/conversations/c1/goal", { goal: "g" })).json(), { app: true });
  await s.send("/api/conversations/c1/messages");
  assert.deepEqual((await s.send("/api/conversations/c1/undo", {})).json(), { ok: true });
  assert.ok(asked(s.calls).includes("POST /api/conversations/c1/undo {}"));
  await s.switched.giveBack();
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
  for (const body of [{ decision: "always" }, { decision: "allow", grant: "day" }, { decision: "allow", edit: "x" }]) {
    assert.equal((await s.send("/api/conversations/c1/approvals/a1", body)).statusCode, 409, JSON.stringify(body));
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
