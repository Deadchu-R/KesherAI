import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type { Conversation } from "@kesher/shared";
import { HostedTurns } from "./hosted-turns.js";

const TOKEN = "test-token-0123456789";

/** The app's chat routes with the switch in front, and a kesherd that answers as told. */
async function setup(o: { ready?: boolean; owner?: string; hooks?: number; kept?: string; chat?: Partial<Conversation>; sessions?: boolean; message?: number; running?: boolean; left?: boolean; view?: () => object | undefined; told?: (e: string) => void } = {}) {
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
    prompt: async (c, said) => `made-up prompt of ${c.id} for ${said}`,
    pollMs: [1, 1],
    told: (id, e) => o.told?.(`${id} ${e.type}`),
    fetch: async (input, init) => {
      const url = new URL(String(input));
      calls.push({ call: `${init?.method ?? "GET"} ${url.pathname}${init?.body ? ` ${String(init.body)}` : ""}`, headers: init?.headers as Record<string, string> });
      if (url.pathname === "/api/turns/owner") {
        if (init?.body) owner = (JSON.parse(String(init.body)) as { owner: string }).owner;
        return new Response(JSON.stringify({ owner, closed: [] }));
      }
      if (o.view && url.pathname === "/api/turns/chats/c1" && (init?.method ?? "GET") === "GET") {
        const view = o.view();
        return new Response(JSON.stringify(view ?? {}), { status: view ? 200 : 503 });
      }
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
  app.get("/api/conversations/:id", own);
  app.get("/api/conversations/:id/events", own);
  await switched.start();
  const send = (url: string, payload: object = { text: " hi " }, method: "POST" | "PATCH" | "GET" = "POST", headers: Record<string, string> = {}) => app.inject({ method, url, headers, ...(method === "GET" ? {} : { payload }) });
  return { switched, calls, ran, send, config, lose: () => (owner = "app") };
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
  assert.deepEqual(asked(posts), ['POST /api/turns/chats/c1/messages {"text":"hi","system":"made-up prompt of c1 for hi"}', 'POST /api/turns/chats/c1/stop {"after":"clear"}']);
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
  assert.ok(asked(s.calls).includes('POST /api/turns/chats/c1/messages {"text":"hi","system":"made-up prompt of c1 for hi"}'), "nothing joins a running turn");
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
  assert.deepEqual(asked(s.calls), ["GET /api/turns/owner", 'POST /api/turns/owner {"owner":"app"}', 'POST /api/turns/owner {"owner":"kesherd"}', 'POST /v1/turn-keys {"hello":true,"keys":[]}']);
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

test("hosted turns: the answer reaches the page while it is written", async () => {
  const event = { type: "assistant", turn: 1, text: "made-up answer", seq: 1, at: "" };
  const look = (text: string) => ({ status: "running", events: [], writing: { turn: 1, text } });
  const looks = [look("made-up"), look("made-up answer"), { status: "idle", events: [event] }];
  const s = await setup({ view: () => looks.shift() });
  const page = await s.send("/api/conversations/c1/events", {}, "GET");
  const sent = page.body.split("\n").filter((l) => l.startsWith("data:")).map((l) => JSON.parse(l.slice(5)) as { type: string; text?: string });
  assert.deepEqual(sent.filter((e) => e.type !== "info" && e.type !== "ping").map((e) => [e.type, e.text]), [["assistant_delta", "made-up"], ["assistant_delta", " answer"], ["assistant", "made-up answer"]]);
  await s.switched.giveBack();
});

test("hosted turns: the keys go to kesherd only while it holds the turns, and before a message", async () => {
  const off = await setup({ ready: false });
  await off.send("/api/conversations/c1/messages");
  assert.ok(!asked(off.calls).some((c) => c.includes("/v1/turn-keys")));
  const s = await setup();
  await s.send("/api/conversations/c1/messages");
  await s.switched.giveBack();
  const keys = asked(s.calls).filter((c) => c.includes("/v1/turn-keys") || c.includes("/messages"));
  assert.deepEqual(keys, ['POST /v1/turn-keys {"hello":true,"keys":[]}', 'POST /v1/turn-keys {"keys":[]}', 'POST /api/turns/chats/c1/messages {"text":"hi","system":"made-up prompt of c1 for hi"}', 'POST /v1/turn-keys {"bye":true}']);
});

test("hosted turns: waiting cards are listed and told of, and an answer from a list is checked like one in the chat", async () => {
  const request = { type: "approval_request", requestId: "a1", callId: "x", name: "run_command", input: { command: "rm -rf ../x" }, preview: "rm -rf ../x", reason: "This command deletes files outside the project folder, so it always needs your approval.", seq: 2, at: "2027-01-01T00:00:00.000Z" };
  const question = { type: "question", questionId: "q1", question: "Which?", seq: 3, at: "2027-01-01T00:00:01.000Z" };
  const view = { status: "waiting", events: [request, question], pendingApprovals: ["a1"], pendingQuestions: ["q1"] };
  const told: string[] = [];
  const o = { hooks: 0, view: () => view, told: (e: string) => told.push(e) };
  const s = await setup(o);
  await s.send("/api/conversations/c1/messages");
  for (let i = 0; i < 200 && told.length < 2; i++) await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(told, ["c1 approval_request", "c1 question"]);
  const [[id, live] = []] = [...s.switched.views()];
  assert.equal(id, "c1");
  assert.deepEqual([live!.info().pendingApprovals, live!.info().pendingQuestions], [["a1"], ["q1"]]);
  const answers = () => asked(s.calls).filter((c) => /^POST .*\/(approvals|answers)\//.test(c));
  // A high-risk step is not approved from another device, by a list or in the chat.
  assert.equal((await s.switched.decide("c1", "a1", { decision: "allow" }, false)).ok, false);
  assert.equal((await s.send("/api/conversations/c1/approvals/a1", { decision: "allow" }, "POST", { "x-forwarded-for": "203.0.113.9" })).statusCode, 403);
  o.hooks = 1;
  assert.equal((await s.switched.decide("c1", "q1", { text: "blue" }, true)).ok, false, "checked again");
  o.hooks = 0;
  assert.deepEqual(answers(), []);
  assert.deepEqual(await s.switched.decide("c1", "a1", { decision: "deny" }, false), { ok: true });
  assert.deepEqual(await s.switched.decide("c1", "q1", { text: "blue" }, false), { ok: true });
  assert.equal(answers().length, 2);
  assert.equal((await s.switched.decide("c1", "other", { decision: "deny" }, true)).ok, false);
  view.status = "idle";
  view.pendingApprovals = [];
  view.pendingQuestions = [];
  for (let i = 0; i < 200 && told.length < 4; i++) await new Promise((done) => setTimeout(done, 5));
  assert.deepEqual(told.slice(2), ["c1 approval_result", "c1 answer"]);
  assert.deepEqual([...s.switched.views()], []);
  await s.switched.giveBack();
});
