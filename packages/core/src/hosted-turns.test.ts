import assert from "node:assert/strict";
import { test } from "node:test";
import Fastify from "fastify";
import type { Conversation } from "@kesher/shared";
import { HostedTurns } from "./hosted-turns.js";

const TOKEN = "test-token-0123456789";

/** The app's chat routes with the switch in front, and a kesherd that answers as told. */
async function setup(o: { ready?: boolean; owner?: string; hooks?: number; kept?: string; chat?: Partial<Conversation>; sessions?: boolean; message?: number; running?: boolean; left?: boolean; view?: () => object | undefined; told?: (e: string) => void; busy?: boolean; keep?: unknown[]; commands?: object[] } = {}) {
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
      if (o.commands && url.pathname.endsWith("/commands")) return new Response(JSON.stringify({ commands: o.commands }));
      if (url.pathname.endsWith("/release") && o.busy) return new Response("{}", { status: 409 });
      if (o.view && url.pathname === "/api/turns/chats/c1" && (init?.method ?? "GET") === "GET") {
        const view = o.view();
        return new Response(JSON.stringify(view ?? {}), { status: view ? 200 : 503 });
      }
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
  for (const path of ["retry", "compact", "goal", "undo"]) app.post(`/api/conversations/:id/${path}`, own);
  app.patch("/api/conversations/:id/queue/:qid", own);
  app.post("/api/conversations/:id/queue/:qid/now", own);
  app.post("/api/conversations/:id/messages", own);
  app.post("/api/conversations/:id/stop", own);
  app.post("/api/conversations/:id/approvals/:requestId", own);
  app.get("/api/conversations/:id/approvals/:requestId/match", own);
  app.post("/api/conversations/:id/answers/:questionId", own);
  app.patch("/api/conversations/:id", own);
  app.delete("/api/conversations/:id", own);
  app.get("/api/conversations/:id/commands", own);
  app.get("/api/conversations/:id/commands/:cid/output", own);
  app.post("/api/conversations/:id/commands/:cid/stop", own);
  app.get("/api/conversations/:id", own);
  app.get("/api/conversations/:id/events", own);
  await switched.start();
  const send = (url: string, payload: object = { text: " hi " }, method: "POST" | "PATCH" | "GET" = "POST", headers: Record<string, string> = {}) => app.inject({ method, url, headers, ...(method === "GET" ? {} : { payload }) });
  const remove = (url: string) => app.inject({ method: "DELETE", url });
  return { switched, calls, ran, kept, send, remove, config, lose: () => (owner = "app") };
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
  assert.deepEqual(asked(posts), ['POST /api/turns/chats/c1/messages {"text":"hi","system":"made-up prompt of c1 for hi"}', 'POST /api/turns/chats/c1/stop {"after":"clear"}']);
  assert.equal(posts[0]!.headers["x-kesher-clear"], encodeURIComponent("hooks,guard,gate"));
  assert.equal(posts[0]!.headers["x-kesher-folder"], encodeURIComponent("/made up"));
  assert.equal((await s.send("/api/conversations/c1/approvals/a1", { decision: "always" })).statusCode, 409);
  assert.deepEqual(s.ran, []);
  assert.deepEqual((await s.send("/api/conversations/c1", {}, "GET")).json(), { app: true });
});

const ran = (calls: Array<{ call: string }>) => asked(calls).filter((c) => c.includes("/chats/") && !c.includes("/release"));

test("hosted turns: a chat with hooks or what kesherd lacks is not sent, and the app runs it", async () => {
  for (const o of [{ hooks: 1 }, { sessions: true }, { chat: { personaId: "p" } }, { chat: { toolsOff: ["files"] } }, { chat: { modelId: "agent/claude" } }, { chat: { auto: true } }]) {
    const s = await setup(o);
    // The app runs it, under its own checks; nothing of it reaches kesherd.
    assert.deepEqual((await s.send("/api/conversations/c1/messages")).json(), { app: true }, JSON.stringify(o));
    assert.deepEqual(ran(s.calls), [], JSON.stringify(o));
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
  assert.deepEqual(messages().slice(1), ['POST /api/turns/chats/c1/messages {"text":"three","system":"made-up prompt of c1 for three"}', 'POST /api/turns/chats/c1/messages {"text":"2","system":"made-up prompt of c1 for 2"}']);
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
  await s.send("/api/conversations/c1/messages");
  assert.equal((await patch({ mode: "auto" })).statusCode, 200);
  assert.equal((await patch({ web: { depth: "deep" } })).statusCode, 200);
  // A rename goes to the app, once kesherd has let the chat go.
  assert.deepEqual((await patch({ mode: "auto", title: "x" })).json(), { app: true });
  assert.equal(asked(s.calls).at(-1), "POST /api/turns/chats/c1/release {}");
  await s.send("/api/conversations/c1/messages");
  assert.equal((await patch({ mode: "all" })).statusCode, 400);
  o.hooks = 1;
  assert.equal((await patch({ mode: "auto-edit" })).statusCode, 409);
  assert.equal((await patch({ mode: "plan" })).statusCode, 200, "a stricter mode needs no check");
  assert.deepEqual(asked(s.calls.filter((c) => c.call.includes("/settings"))), [
    'POST /api/turns/chats/c1/settings {"mode":"auto"}',
    'POST /api/turns/chats/c1/settings {"web":{"depth":"deep"}}',
    'POST /api/turns/chats/c1/settings {"mode":"plan"}',
  ]);
  assert.deepEqual(s.ran, ["PATCH /api/conversations/:id"]);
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
  await until(() => asked(s.calls).includes('POST /api/turns/chats/c1/wake {"system":"made-up prompt of c1 for "}'));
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

test("hosted turns: a held chat kesherd no longer takes goes back to the app, once it rests", async () => {
  const o = { hooks: 0, running: false, busy: false };
  const s = await setup(o);
  await s.send("/api/conversations/c1/messages", { text: "one" });
  Object.assign(o, { hooks: 1, busy: true });
  assert.equal((await s.send("/api/conversations/c1/messages", { text: "two" })).statusCode, 409);
  assert.equal((await s.send("/api/conversations/c1", { title: "x" }, "PATCH")).statusCode, 409);
  assert.deepEqual(s.ran, []);
  o.busy = false;
  assert.deepEqual((await s.send("/api/conversations/c1/messages", { text: "two" })).json(), { app: true });
  assert.equal(ran(s.calls).filter((c) => c.startsWith("POST /api/turns/chats/c1/messages")).length, 1);
  await s.switched.giveBack();
});

test("hosted turns: rename, delete, model and pin are the app's, after kesherd lets the chat go", async () => {
  const s = await setup();
  for (const body of [{ title: "x" }, { pinned: true }, { modelId: "cloud/n" }]) {
    await s.send("/api/conversations/c1/messages");
    assert.deepEqual((await s.send("/api/conversations/c1", body, "PATCH")).json(), { app: true }, JSON.stringify(body));
    assert.equal(asked(s.calls).at(-1), "POST /api/turns/chats/c1/release {}");
  }
  await s.send("/api/conversations/c1/messages");
  assert.deepEqual((await s.send("/api/conversations/c1", {}, "GET")).json(), { app: true });
  assert.deepEqual((await s.switched.away("c1", "go", async () => undefined)), false);
  await s.send("/api/conversations/c1/messages");
  const gone = await s.remove("/api/conversations/c1");
  assert.deepEqual(gone.json(), { app: true });
  assert.deepEqual(asked(s.calls).slice(-2), ["POST /api/turns/chats/c1/release {}", "GET /api/turns/chats/c1/commands"]);
  await s.switched.giveBack();
});

test("hosted turns: deleting a chat stops what of it still runs in the background in kesherd", async () => {
  const s = await setup({ commands: [{ id: "ab12", state: "running" }, { id: "cd34", state: "exited" }] });
  await s.send("/api/conversations/c1/messages");
  assert.deepEqual((await s.remove("/api/conversations/c1")).json(), { app: true });
  assert.deepEqual(asked(s.calls).filter((c) => c.startsWith("POST") && c.includes("/commands/")), ["POST /api/turns/chats/c1/commands/ab12/stop {}"]);
  await s.switched.giveBack();
});
