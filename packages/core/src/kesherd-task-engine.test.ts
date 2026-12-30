import assert from "node:assert/strict";
import { test } from "node:test";
import { KesherdTaskEngine, type KesherdEngineHost, type KesherdEngineOptions } from "./kesherd-task-engine.js";
import { waitFor } from "./test-util.js";

const TOKEN = "test-token-0123456789";
const URL_BASE = "http://127.0.0.1:7429";
const GITHUB = "gho_made-up-token";

type Request = { method: string; path: string; by: string | null; body: Record<string, unknown> | undefined };
type Reply = { status?: number; value: unknown };

/** A made-up kesherd: it records each request, answers the routes by `route`, and holds the long poll until a call waits. */
function fakeKesherd(route: (r: Request) => Reply | Promise<Reply> = () => ({ value: null })) {
  const requests: Request[] = [];
  const exchanges: Record<string, unknown>[] = [];
  let queue: Array<{ id: number; name: string; args: unknown }> = [];
  let wake: (() => void) | undefined;
  let last = 0;
  const fake = {
    requests,
    exchanges,
    seated: true,
    /** Queues a host call; its id. */
    call(name: string, args: unknown = {}): number {
      queue.push({ id: ++last, name, args });
      wake?.();
      return last;
    },
    /** The answer the app gave to a host call. */
    async answer(id: number): Promise<Record<string, unknown>> {
      const of = () => exchanges.flatMap((e) => (e.done ?? []) as Array<Record<string, unknown>>).find((d) => d.id === id);
      await waitFor(() => !!of());
      return of()!;
    },
    fetch: (async (url: string | URL, init?: RequestInit) => {
      const u = new URL(String(url));
      const headers = init?.headers as Record<string, string>;
      assert.equal(headers.authorization, `Bearer ${TOKEN}`);
      assert.equal(init?.redirect, "error");
      const body = init?.body === undefined ? undefined : (JSON.parse(String(init.body)) as Record<string, unknown>);
      const by = headers["x-kesher-by"];
      const request = { method: init?.method ?? "GET", path: `${u.pathname}${u.search}`, by: by === undefined ? null : decodeURIComponent(by), body };
      if (u.pathname !== "/v1/task-engine") {
        requests.push(request);
        const r = await route(request);
        return Response.json(r.value, { status: r.status ?? 200 });
      }
      exchanges.push(body!);
      if (!fake.seated) return Response.json({ error: "no task engine here" }, { status: 503 });
      if (!queue.length && Number(body!.wait) > 0) {
        await new Promise<void>((resolve, reject) => {
          wake = resolve;
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
        });
      }
      const calls = queue;
      queue = [];
      return Response.json({ calls });
    }) as typeof fetch,
  };
  return fake;
}

function host(over: Partial<KesherdEngineHost> = {}): KesherdEngineHost {
  return { settings: () => ({ enabled: true, repo: "/made/up", dailyCap: 5 }), notify: () => undefined, busy: async () => ({ free: true, reasons: [], games: 0 }), ...over };
}

function engineFor(k: ReturnType<typeof fakeKesherd>, over: Partial<KesherdEngineOptions> = {}): KesherdTaskEngine {
  return new KesherdTaskEngine({ target: { url: URL_BASE, token: TOKEN }, dataDir: "/made/up/data", host: host(), fetch: k.fetch, retryMaxMs: 10, ...over });
}

const refused = (code: number) => (e: unknown) => (e as { code?: number }).code === code;

test("the routes name only the verified caller given, never one of their own", async () => {
  const k = fakeKesherd((r) => ({ value: r.path.endsWith("/stop") ? { stopped: true } : { id: "a" } }));
  const e = engineFor(k);
  await e.state(false, 120);
  await e.state(true);
  await e.run("a", { here: false });
  await e.run("a", { here: true });
  await e.run("a", { approvedBy: "hub:phone 1" });
  await e.queueAdd("a", "device-1");
  await e.queueAdd("a", "");
  await e.release("a");
  assert.equal(await e.stop("a"), true);
  assert.deepEqual(k.requests.map((r) => [r.method, r.path, r.by]), [
    ["GET", "/api/task-engine?tz=120", null],
    ["GET", "/api/task-engine", "pc"],
    ["POST", "/api/task-engine/tasks/a/run", null],
    ["POST", "/api/task-engine/tasks/a/run", "pc"],
    ["POST", "/api/task-engine/tasks/a/run", "hub:phone 1"],
    ["POST", "/api/task-engine/tasks/a/queue", "device-1"],
    ["POST", "/api/task-engine/tasks/a/queue", null],
    ["POST", "/api/task-engine/tasks/a/release", "pc"],
    ["POST", "/api/task-engine/tasks/a/stop", null],
  ]);
  for (const id of ["..", ".", ""]) await assert.rejects(e.task(id), refused(404));
  assert.equal(k.requests.length, 9);
});

test("refusals keep their status, and what the routes cannot carry is refused rather than dropped", async () => {
  const k = fakeKesherd((r) => (r.path.endsWith("/answer") ? { status: 410, value: { error: "That step is no longer waiting." } } : r.path.includes("step-rules") ? { status: 404, value: { error: "There is no such rule." } } : { status: 409, value: { error: "It is running." } }));
  const e = engineFor(k);
  await assert.rejects(e.markBuilt("a"), (x: Error) => refused(409)(x) && x.message === "It is running.");
  assert.equal(await e.answer("a", "r1", "allow"), false);
  assert.deepEqual(await e.editStep("a", "r1", "ls"), { ok: false, code: 410, error: "That step is no longer waiting." });
  assert.equal(await e.removeStepRule("k&y"), false);
  const sent = k.requests.length;
  await assert.rejects(e.run("a", { approvedBy: "device-1", byItself: true }), refused(501));
  assert.equal(k.requests.length, sent);
  await assert.rejects(e.reassign("a", "codex", { again: true }), refused(409));
  assert.deepEqual(k.requests.at(-1)!.body, { to: "codex", again: true });
});

test("a method without a route goes by name, as this computer; the worktree cleanup answers names", async () => {
  const k = fakeKesherd((r) => ({ value: r.path.endsWith("cleanup") ? { dryRun: true, kept: 2, removed: [{ name: "task-1", reason: "merged" }] } : null }));
  const e = engineFor(k);
  assert.equal(await e.workList(), undefined);
  await e.setPriority("a", "high");
  assert.deepEqual(k.requests.map((r) => [r.path, r.by, r.body]), [
    ["/api/task-engine/call/workList", "pc", { args: [] }],
    ["/api/task-engine/call/setPriority", "pc", { args: ["a", "high"] }],
  ]);
  const cleaned = await e.cleanupForChat(true);
  assert.deepEqual([cleaned.dryRun, cleaned.kept, cleaned.removed], [true, 2, [{ path: "task-1", reason: "merged" }]]);
  assert.deepEqual(k.requests.at(-1)!.body, { remove: false });
});

test("an add keeps every field, an answered ask goes as one, a skip keeps its note", async () => {
  const k = fakeKesherd(() => ({ value: { id: "a" } }));
  const e = engineFor(k);
  await e.add({ title: "t", goal: "g", paths: ["docs/a.md"], held: true, maxFiles: Number.NaN });
  await e.run("a", { approvedBy: "device-1" });
  await e.run("a", { here: false });
  await e.skip("a", "Replaced by b.");
  await e.skip("a");
  assert.deepEqual(k.requests.map((r) => [r.path, r.by, r.body]), [
    ["/api/task-engine/tasks", "pc", { title: "t", goal: "g", paths: ["docs/a.md"], held: true, maxFiles: 15 }],
    ["/api/task-engine/tasks/a/run", "device-1", { approved: true }],
    ["/api/task-engine/tasks/a/run", null, undefined],
    ["/api/task-engine/tasks/a/skip", "pc", { note: "Replaced by b." }],
    ["/api/task-engine/tasks/a/skip", null, undefined],
  ]);
});

test("whether an executor is open is asked each time; a measure runs here and refuses a busy PC", async () => {
  let open = true;
  const k = fakeKesherd(() => ({ value: open }));
  const e = engineFor(k);
  assert.equal(await e.executorOpen("a", "codex"), true);
  open = false;
  assert.equal(await e.executorOpen("a", "codex"), false);
  await assert.rejects(e.dispatchMeasure("m.gguf"), /needs the engine/);
  const busy = engineFor(k, { host: { ...host(), busy: async () => ({ free: false, reasons: ["game"] }), dispatchModel: { ask: async () => undefined, peakRssMb: async () => undefined } } });
  await assert.rejects(busy.dispatchMeasure("m.gguf"), /busy/);
});

test("a kesherd that is not on this computer gets nothing", async () => {
  const e = engineFor(fakeKesherd(), { target: { url: "http://192.168.1.4:7429", token: TOKEN }, fetch: (() => assert.fail("no request")) as typeof fetch });
  await assert.rejects(e.list(), refused(503));
});

test("the host channel: settings copy, the token in memory only, host calls served by the app's own code", async () => {
  const notes: string[] = [];
  const k = fakeKesherd((r) => ({ value: r.path.endsWith("openAsks") ? [{ title: "t", text: "g", where: "b", ask: { requestId: "r", at: 0, until: Date.now() + 60_000, left: 1 } }] : null }));
  const e = engineFor(k, {
    githubToken: () => GITHUB,
    copy: () => ({ lang: "he" }),
    host: host({ notify: (title) => void notes.push(title), board: { read: async () => ({ rev: 3 }) } as unknown as KesherdEngineHost["board"] }),
  });
  let changes = 0;
  e.onChange(() => changes++);
  e.start();
  try {
    await waitFor(() => k.requests.some((r) => r.path === "/api/task-engine/settings"));
    const settings = k.requests.find((r) => r.path === "/api/task-engine/settings")!;
    assert.deepEqual([settings.method, settings.by, settings.body], ["PUT", "pc", { settings: { enabled: true, repo: "/made/up", dailyCap: 5 }, me: {}, lang: "he" }]);
    assert.deepEqual(await e.answer("a", "r", "deny"), true);

    assert.deepEqual((await k.answer(k.call("board.read"))).result, { rev: 3 });
    const note = k.call("notify", { title: "Run?", body: "b" });
    assert.equal((await k.answer(note)).result, null);
    assert.deepEqual(notes, ["Run?"]);
    assert.match(String((await k.answer(k.call("rm"))).error), /cannot do rm/);
    assert.match(String((await k.answer(k.call("coder.run", { model: "opencode-go/m" }))).error), /cannot do coder\.run|no text/);
    k.call("changed");
    await waitFor(() => changes === 1);
    assert.equal(e.openAsks().length, 1);

    const first = k.exchanges[0]!;
    assert.equal(first.hello, true);
    assert.equal("github" in first, false, "no token before kesherd answered with an engine");
    assert.ok(k.exchanges.some((x) => x.github === GITHUB));
    const elsewhere = JSON.stringify([k.requests, k.exchanges.map(({ github: _, ...rest }) => rest)]);
    assert.equal(elsewhere.includes(GITHUB), false);
  } finally {
    await e.close();
  }
});

test("an engine that cannot be asked is never idle", async () => {
  let answers = false;
  const k = fakeKesherd((r) => (r.path.endsWith("runningTask") && !answers ? { status: 501, value: { error: "Not here." } } : { value: null }));
  const e = engineFor(k, { copy: () => ({ lang: "en" }) });
  const maybe = { id: "", title: "The task engine did not answer (a task may be running)" };
  assert.deepEqual(e.runningTask(), maybe, "before kesherd was reached");
  let changes = 0;
  e.onChange(() => changes++);
  e.start();
  try {
    await waitFor(() => k.requests.some((r) => r.path.endsWith("runningTask")));
    k.call("changed");
    await waitFor(() => changes === 1);
    assert.deepEqual(e.runningTask(), maybe, "a refused read is not an idle engine");
    answers = true;
    k.call("changed");
    await waitFor(() => changes === 2);
    assert.equal(e.runningTask(), undefined);
  } finally {
    await e.close();
  }
  assert.deepEqual(e.runningTask(), maybe, "after the link ended");
});

test("a kesherd with no engine never gets the token", async () => {
  const k = fakeKesherd();
  k.seated = false;
  const e = engineFor(k, { githubToken: () => GITHUB });
  e.start();
  try {
    await waitFor(() => k.exchanges.length >= 3);
  } finally {
    await e.close();
  }
  assert.ok(k.exchanges.every((x) => x.hello === true && !("github" in x)));
  assert.equal(k.requests.length, 0);
});

test("an answer from before a reconnect is dropped and its run stopped", async () => {
  const k = fakeKesherd();
  let stopped = false;
  let finish!: (v: string) => void;
  const run = (_q: string, signal: AbortSignal) => {
    signal.addEventListener("abort", () => (stopped = true));
    return new Promise<string>((resolve) => (finish = resolve));
  };
  const e = engineFor(k, { host: host({ research: { ready: () => true, run } }) });
  e.start();
  try {
    const old = k.call("research.run", { question: "q" });
    await waitFor(() => !!finish);
    k.seated = false;
    k.call("changed");
    await waitFor(() => k.exchanges.filter((x) => x.hello === true).length >= 2);
    k.seated = true;
    await waitFor(() => stopped);
    finish("late");
    await k.answer(k.call("gameActive"));
    assert.equal(k.exchanges.some((x) => ((x.done ?? []) as Array<{ id: number }>).some((d) => d.id === old)), false);
  } finally {
    await e.close();
  }
});

test("a chat agent's message ask takes two steps; no engine or a cancel is never a yes", async () => {
  let limit = false;
  const k = fakeKesherd((r) => {
    if (r.path.endsWith("/call/askMessage")) return limit ? { status: 429, value: { error: "Today's limit is reached." } } : { value: { requestId: (r.body!.args as unknown[])[1], left: 3 } };
    return { value: r.path.endsWith("run-answer") ? { ok: true } : null };
  });
  const e = engineFor(k);
  e.start();
  try {
    const info = { title: "t", text: "x", where: "w" };
    const asked = e.askMessage(info);
    assert.equal(await e.answerMessage("another-id", "allow", "pc"), false);
    assert.equal(k.requests.some((r) => r.path.endsWith("run-answer")), false);
    assert.equal(await e.answerMessage(asked.ask.requestId, "allow", "device-1"), true);
    assert.equal(k.requests.find((r) => r.path.endsWith("run-answer"))!.by, "device-1");
    k.call("messageAnswered", { requestId: asked.ask.requestId, answer: "allow" });
    assert.equal(await asked.answer, "allow");

    const dropped = e.askMessage(info);
    dropped.cancel();
    assert.equal(await dropped.answer, "deny");
    await waitFor(() => k.requests.some((r) => r.path.endsWith("/call/cancelMessage")));

    limit = true;
    await assert.rejects(e.askMessage(info).answer, refused(429));
  } finally {
    await e.close();
  }
});

test("handing a task to a chat: the engine asks chat.open and only then, once", async () => {
  let asked = 0;
  const k = fakeKesherd(async (r) => {
    if (!r.path.endsWith("/call/handToChat")) return { value: null };
    const opened = await k.answer(k.call("chat.open", { id: "a", who: "a tester agent" }));
    return { value: (opened.result as { title: string }).title };
  });
  const e = engineFor(k);
  e.start();
  try {
    const one = e.handToChat("a", "a tester agent", async () => `chat ${++asked}`);
    await assert.rejects(e.handToChat("a", "a tester agent", async () => "second"), refused(409));
    assert.equal(await one, "chat 1");
    assert.match(String((await k.answer(k.call("chat.open", { id: "a" }))).error), /cannot do chat\.open/);
    assert.equal(asked, 1);
  } finally {
    await e.close();
  }
});

test("a coding run the engine asks for is held to the request budget and the repeat limit", async () => {
  const k = fakeKesherd();
  const signals: AbortSignal[] = [];
  const coder = {
    ready: () => true,
    models: async () => [],
    run: async (o: { model: string; signal: AbortSignal; onStep: (n: number, step?: { tool: string; args?: unknown }) => void }) => {
      signals.push(o.signal);
      // "ends": one step and an answer; "loops": the same step again and again; "spends": step after step.
      if (o.model === "opencode-go/ends") {
        o.onStep(1, { tool: "read_file", args: "a" });
        return { text: "done" };
      }
      for (let n = 1; !o.signal.aborted && n <= 1000; n++) o.onStep(n, { tool: "bash", args: o.model === "opencode-go/loops" ? "same" : n });
      return new Promise<{ text: string }>(() => undefined);
    },
  };
  const e = engineFor(k, { host: host({ coder }) });
  e.start();
  await waitFor(() => k.exchanges.length > 0);
  const run = (model: string) => k.answer(k.call("coder.run", { worktree: "/made/up/w", title: "t", prompt: "p", model }));
  assert.deepEqual((await run("opencode-go/ends")).result, { text: "done" });
  assert.match(String((await run("opencode-go/loops")).error), /same step repeated/);
  assert.match(String((await run("opencode-go/spends")).error), /request budget/);
  assert.deepEqual(signals.map((s) => s.aborted), [false, true, true]);
  await e.close();
});

test("what kesherd's watchdog and feeder ask is answered by the app, and refused by one that cannot", async () => {
  const restarted: string[] = [];
  const k = fakeKesherd();
  const loops = { selfWorkRun: async () => undefined, selfWorkRestart: async (why: string) => void restarted.push(why), claudeAgents: async () => [{ title: "made-up", state: "running" }], selfWorkCurrent: () => undefined, releaseHold: () => undefined, routines: () => ({ runPipeline: async () => ({ ok: true, message: "", link: "" }), runPrompt: async () => ({ ok: true, message: "", link: "" }), notify: async () => undefined }) };
  const e = engineFor(k, { host: host({ loops }) });
  e.start();
  const run = k.call("selfWork.run");
  // No run yet is an answer without a value, which kesherd reads as null.
  assert.equal((await k.answer(run)).result ?? null, null);
  await k.answer(k.call("selfWork.restart", { why: "it stopped" }));
  assert.deepEqual(restarted, ["it stopped"]);
  assert.deepEqual((await k.answer(k.call("claude.agents"))).result, [{ title: "made-up", state: "running" }]);
  await e.close();
  const bare = engineFor(k);
  bare.start();
  assert.match(String((await k.answer(k.call("selfWork.run"))).error), /cannot do selfWork\.run/);
  await bare.close();
});
