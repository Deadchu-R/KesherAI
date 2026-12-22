import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentEvent } from "@kesher/shared";
import { Notifier, askRisk, downloadNote } from "./notify.js";
import { ApprovalBroker } from "./approval-broker.js";
import type { PhoneMessage } from "./phone-push.js";
import { waitFor } from "./test-util.js";

const settings = { ntfy: { enabled: true, server: "https://ntfy.example", topic: "kesher-abc" }, desktop: true, minSeconds: 0, includeText: false, waiting: true, approveButtons: true, waitingSeconds: 60 };
const ev = (e: Record<string, unknown>) => ({ seq: 1, at: "", ...e }) as AgentEvent;

test("long work ends: one notification to the phone and the desktop, title only by default", async () => {
  const posts: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const shown: string[] = [];
  const n = new Notifier(() => settings, {
    desktop: (x) => (shown.push(x.title), true),
    publicUrl: () => "https://abc.trycloudflare.com",
    fetch: (async (url: string, init: RequestInit) => {
      posts.push({ url, headers: init.headers as Record<string, string>, body: String(init.body) });
      return new Response("{}");
    }) as unknown as typeof fetch,
  });
  n.onConversationEvent("c1", () => "שיחה על Unity", ev({ type: "status", status: "running" }), () => "secret answer");
  n.onConversationEvent("c1", () => "שיחה על Unity", ev({ type: "status", status: "idle" }), () => "secret answer");
  await waitFor(() => posts.length > 0);
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.url, "https://ntfy.example/kesher-abc");
  assert.match(posts[0]!.headers.Title!, /^=\?UTF-8\?B\?/);
  assert.equal(Buffer.from(posts[0]!.headers.Title!.slice(10, -2), "base64").toString(), "Done: שיחה על Unity");
  assert.equal(posts[0]!.headers.Click, "https://abc.trycloudflare.com/#/c/c1");
  assert.doesNotMatch(posts[0]!.body, /secret/);
  assert.deepEqual(shown, ["Done: שיחה על Unity"]);
  // Idle without a start (e.g. opening a conversation) sends nothing.
  n.onConversationEvent("c2", () => "x", ev({ type: "status", status: "idle" }), () => undefined);
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posts.length, 1);
  n.close();
});

test("short work and channels that are off send nothing", async () => {
  let posts = 0;
  const n = new Notifier(() => ({ ...settings, minSeconds: 60, desktop: false }), { fetch: (async () => (posts++, new Response(""))) as unknown as typeof fetch });
  n.onConversationEvent("c", () => "t", ev({ type: "status", status: "running" }), () => undefined);
  n.onConversationEvent("c", () => "t", ev({ type: "status", status: "idle" }), () => undefined);
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(posts, 0);
  assert.equal(Notifier.newTopic().length > 20, true);
});

test("an approval waiting: Approve / Deny buttons that work once", async () => {
  const posts: Array<{ url: string; body: string }> = [];
  const decided: string[] = [];
  const n = new Notifier(() => ({ ...settings, waitingSeconds: 0 }), {
    publicUrl: () => "https://abc.trycloudflare.com",
    decide: async (c, r, d) => (decided.push(`${c}/${r}/${d}`), true),
    fetch: (async (url: string, init: RequestInit) => (posts.push({ url, body: String(init.body) }), new Response("{}"))) as unknown as typeof fetch,
  });
  n.onConversationEvent("c1", () => "Build", ev({ type: "approval_request", requestId: "r1", callId: "x", name: "run_command", input: {}, preview: "rm -rf build" }), () => undefined);
  await waitFor(() => posts.length > 0);
  assert.equal(posts.length, 1);
  assert.equal(posts[0]!.url, "https://ntfy.example");
  const j = JSON.parse(posts[0]!.body) as { topic: string; message: string; actions: Array<{ label: string; url: string; method: string }> };
  assert.equal(j.topic, "kesher-abc");
  assert.match(j.message, /run_command/);
  assert.doesNotMatch(j.message, /rm -rf/);
  assert.deepEqual(j.actions.map((a) => [a.label, a.method]), [["אשר", "POST"], ["דחה", "POST"]], "Hebrew unless the phone said English");
  const code = /quick-approve\/([\w-]{32})\?d=allow&via=ntfy$/.exec(j.actions[0]!.url)![1]!;
  assert.equal(await n.quickDecide(code, "allow"), true);
  assert.deepEqual(decided, ["c1/r1/allow"]);
  // Used once: the same code (or a made-up one) does nothing.
  assert.equal(await n.quickDecide(code, "deny"), false);
  assert.equal(await n.quickDecide("x".repeat(32), "allow"), false);
  n.close();
});

test("the button's address needs no token, only a code that is waiting", async () => {
  const { mkdtemp } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createKesherServer } = await import("./server.js");
  const server = await createKesherServer({ dataDir: await mkdtemp(join(tmpdir(), "kesher-quick-")), autodetect: false, pluginRoots: [] });
  try {
    const app = server.app;
    const bad = await app.inject({ method: "POST", url: `/api/quick-approve/${"a".repeat(32)}?d=allow`, remoteAddress: "192.168.1.9" });
    assert.equal(bad.statusCode, 410);
    // The answers log's `via` and a key that is not a paired phone's change nothing: the code is still the only key.
    const named = await app.inject({ method: "POST", url: `/api/quick-approve/${"a".repeat(32)}?d=allow&via=watch`, remoteAddress: "192.168.1.9", headers: { authorization: "Bearer kd_not-a-device" } });
    assert.equal(named.statusCode, 410);
    // Every ask button's route is open the same way (the code is the key), and only with a code's form.
    for (const route of ["quick-run", "quick-cancel", "quick-answer"]) {
      const r = await app.inject({ method: "POST", url: `/api/${route}/${"a".repeat(32)}`, remoteAddress: "192.168.1.9" });
      assert.equal(r.statusCode, 410, route);
      assert.equal((await app.inject({ method: "POST", url: `/api/${route}/short`, remoteAddress: "192.168.1.9" })).statusCode, 401, `${route} needs a code's form`);
    }
    const get = await app.inject({ method: "GET", url: `/api/quick-approve/${"a".repeat(32)}?d=allow`, remoteAddress: "192.168.1.9" });
    assert.equal(get.statusCode, 401, "only POST is open");
    const other = await app.inject({ method: "POST", url: "/api/system/restart", remoteAddress: "192.168.1.9" });
    assert.equal(other.statusCode, 401);
  } finally {
    await server.close();
  }
});

test("the last notifications are kept in a file for the notifications page, without the Approve / Deny codes", async () => {
  const { mkdtemp, readFile: rf } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join: j } = await import("node:path");
  const dir = await mkdtemp(j(tmpdir(), "kesher-notes-"));
  const file = j(dir, "notifications.json");
  const settings = { ntfy: { enabled: false, server: "https://ntfy.sh", topic: "t" }, desktop: false, minSeconds: 0, includeText: false, waiting: true, approveButtons: true, waitingSeconds: 60 };
  const a = new Notifier(() => settings as never, { history: file });
  await a.send({ title: "Done", body: "b", path: "#/c/1", actions: [{ label: "Allow", path: "/api/quick/SECRETCODE" }] });
  // The file is written a moment later; a slow machine (CI on Windows) can take longer than a second.
  let saved = "";
  for (let i = 0; i < 50 && !saved; i++) {
    await new Promise((r) => setTimeout(r, 200));
    saved = await rf(file, "utf8").catch(() => "");
  }
  assert.ok(saved.includes("Done") && !saved.includes("SECRETCODE"));
  const b = new Notifier(() => settings as never, { history: file });
  await waitFor(async () => b.sent.length > 0);
  assert.equal(b.sent[0]?.title, "Done");
});

test("watch approvals: a high-risk Approve stays on the phone, the watch gets the question line and the time limit", async () => {
  const got: PhoneMessage[] = [];
  const posts: string[] = [];
  const n = new Notifier(() => ({ ...settings, waitingSeconds: 0, desktop: false, ntfy: { ...settings.ntfy, enabled: false } }), {
    publicUrl: () => "https://abc.trycloudflare.com",
    decide: async () => true,
    app: { deliver: async (m) => (got.push(m), true), hasReceivers: () => true },
    fetch: (async (_u: string, init: RequestInit) => (posts.push(String(init.body)), new Response("{}"))) as unknown as typeof fetch,
  });
  const danger = "This command deletes files outside the project folder, so it always needs your approval.";
  n.onConversationEvent("c1", () => "Build", ev({ type: "approval_request", requestId: "r1", callId: "x", name: "run_command", input: {}, preview: "rm -rf ../x", reason: danger, purpose: "clean the old build" }), () => undefined);
  n.onConversationEvent("c2", () => "Tests", ev({ type: "approval_request", requestId: "r2", callId: "y", name: "run_command", input: {}, preview: "npm test", reason: "Runs a command." }), () => undefined);
  await new Promise((r) => setTimeout(r, 30));
  const high = got.find((m) => m.id === "c1")!;
  assert.equal(high.risk, "high");
  assert.equal(high.q, "run_command: clean the old build", "the question line alone, for the collapsed note and the watch");
  assert.equal(high.ttl, 15 * 60_000, "gone when its buttons stop working");
  assert.deepEqual(high.actions!.map((a) => [a.label, a.watch]), [["אשר", false], ["דחה", undefined]], "Approve only on the phone");
  const low = got.find((m) => m.id === "c2")!;
  assert.equal(low.risk, undefined);
  assert.ok(low.actions!.every((a) => a.watch === undefined), "an ordinary approval: one tap on the watch too");
  n.close();
  // ntfy's buttons reach a watch as they are: only Deny for a high-risk ask.
  const viaNtfy = new Notifier(() => ({ ...settings, waitingSeconds: 0, desktop: false }), {
    publicUrl: () => "https://abc.trycloudflare.com",
    decide: async () => true,
    fetch: (async (_u: string, init: RequestInit) => (posts.push(String(init.body)), new Response("{}"))) as unknown as typeof fetch,
  });
  viaNtfy.onConversationEvent("c1", () => "Build", ev({ type: "approval_request", requestId: "r1", callId: "x", name: "run_command", input: {}, preview: "rm -rf ../x", reason: danger }), () => undefined);
  await waitFor(async () => posts.length > 0);
  assert.deepEqual((JSON.parse(posts.at(-1)!) as { actions: Array<{ label: string }> }).actions.map((a) => a.label), ["דחה"]);
  viaNtfy.close();
});

test("approval broker: signed 120 s challenges, the summary line, Deny only for HIGH, single use", async () => {
  const got: PhoneMessage[] = [];
  const decided: string[] = [];
  let now = 5_000_000;
  const broker = new ApprovalBroker(undefined, undefined, () => now);
  const n = new Notifier(() => ({ ...settings, waitingSeconds: 0, desktop: false, ntfy: { ...settings.ntfy, enabled: false } }), {
    publicUrl: () => "https://abc.trycloudflare.com",
    decide: async (c, r, d) => (decided.push(`${c}/${r}/${d}`), true),
    app: { deliver: async (m) => (got.push(m), true), hasReceivers: () => true },
    broker,
  });
  // Only strings: these commands are classified, never run.
  n.onConversationEvent("c1", () => "Build", ev({ type: "approval_request", requestId: "r1", callId: "x", name: "run_command", input: { command: "npm install left-pad" }, preview: "npm install left-pad", reason: "Runs a command.", purpose: "x".repeat(200) }), () => undefined);
  n.onConversationEvent("c2", () => "Clean", ev({ type: "approval_request", requestId: "r2", callId: "y", name: "run_command", input: { command: "ls && rm -rf ~" }, preview: "", reason: "Runs a command." }), () => undefined);
  await waitFor(async () => got.length >= 2);
  const medium = got.find((m) => m.id === "c1")!;
  assert.equal(medium.ttl, 120_000, "the buttons work as long as the challenge");
  assert.match(medium.q!, /^MEDIUM: run_command: x+…$/);
  assert.equal([...medium.q!].length, 80);
  assert.equal([...medium.wear!.q!].length, 80, "the watch card shows the 80-character summary");
  const high = got.find((m) => m.id === "c2")!;
  assert.equal(high.risk, "high");
  assert.deepEqual(high.actions!.map((a) => a.label), ["דחה"], "a HIGH step: Deny only, Approve at the desktop");
  const code = (m: PhoneMessage, d: string) => new RegExp(`quick-approve/([\\w-]{32})\\?d=${d}`).exec(m.actions!.find((a) => a.path.endsWith(d))!.path)![1]!;
  assert.equal(await n.quickAsk("quick-approve", code(high, "deny"), "deny"), "ok");
  assert.equal(await n.quickAsk("quick-approve", code(medium, "allow"), "allow"), "ok");
  assert.equal(await n.quickAsk("quick-approve", code(medium, "allow"), "allow"), "answered", "used once");
  assert.deepEqual(decided, ["c2/r2/deny", "c1/r1/allow"]);
  // Past 120 s the challenge has expired (only the broker's clock moved here): refused, the desktop card decides.
  n.onConversationEvent("c3", () => "Late", ev({ type: "approval_request", requestId: "r3", callId: "z", name: "run_command", input: { command: "npm test -- --watch" }, preview: "", reason: "Runs a command." }), () => undefined);
  await waitFor(async () => got.some((m) => m.id === "c3"));
  now += 120_001;
  assert.equal(await n.quickAsk("quick-approve", code(got.find((m) => m.id === "c3")!, "allow"), "allow"), "desktop");
  assert.equal(decided.length, 2);
  n.close();
});

test("askRisk: dangerous commands, sensitive steps and screen control are high; ordinary steps and questions are not", () => {
  const ask = (e: Record<string, unknown>) => ev({ type: "approval_request", requestId: "r", callId: "c", name: "run_command", input: {}, preview: "", reason: "Runs a command.", ...e }) as Parameters<typeof askRisk>[0];
  assert.equal(askRisk(ask({})), undefined);
  assert.equal(askRisk(ask({ reason: "This command force-pushes, so it always needs your approval." })), "high");
  assert.equal(askRisk(ask({ name: "computer_use_app" })), "high");
  assert.equal(askRisk(ask({ name: "browser_click", control: { kind: "browser", why: [] } })), "high");
  assert.equal(askRisk(ev({ type: "question", questionId: "q", question: "Pick?" }) as Parameters<typeof askRisk>[0]), undefined);
});

test("ask notifications follow the phone's language: Hebrew by default, English when the phone says so", async () => {
  const he = new Notifier(() => ({ ...settings, waitingSeconds: 0, desktop: false }), { fetch: (async () => new Response("")) as unknown as typeof fetch });
  he.onConversationEvent("c9", () => "x", ev({ type: "status", status: "running" }), () => undefined);
  he.onConversationEvent("c9", () => "x", ev({ type: "question", questionId: "q1", question: "Pick?" }), () => undefined);
  await new Promise((r) => setTimeout(r, 30));
  const heWait = he.sent.find((s) => s.title.startsWith("מחכה לך"))!;
  assert.equal(heWait.body, "הסוכן שאל אותך שאלה.");
  he.close();
  const en = new Notifier(
    () => ({ ...settings, waitingSeconds: 0, desktop: false }),
    { lang: () => "en", fetch: (async () => new Response("")) as unknown as typeof fetch },
  );
  en.onConversationEvent("c9", () => "x", ev({ type: "status", status: "running" }), () => undefined);
  en.onConversationEvent("c9", () => "x", ev({ type: "question", questionId: "q1", question: "Pick?" }), () => undefined);
  await new Promise((r) => setTimeout(r, 30));
  const enWait = en.sent.find((s) => s.title.startsWith("Waiting for you"))!;
  assert.equal(enWait.body, "The agent asked you a question.");
  en.close();
});

test("unanswered chat questions repeat at the configured interval until answered", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const current = { ...settings, waitingSeconds: 30, questionReminderMinutes: 5, ntfy: { ...settings.ntfy, enabled: false } };
  const shown: string[] = [];
  const n = new Notifier(() => current, { desktop: (note) => (shown.push(note.title), true) });
  t.after(() => n.close());

  n.onConversationEvent("c1", () => "Build", ev({ type: "question", questionId: "q1", question: "Continue?" }), () => undefined);
  t.mock.timers.tick(29_999);
  assert.equal(shown.length, 0);
  t.mock.timers.tick(1);
  assert.equal(shown.length, 1);
  t.mock.timers.tick(299_999);
  assert.equal(shown.length, 1);
  t.mock.timers.tick(1);
  assert.equal(shown.length, 2);

  n.onConversationEvent("c1", () => "Build", ev({ type: "answer", questionId: "q1", text: "Continue" }), () => undefined);
  t.mock.timers.tick(600_000);
  assert.equal(shown.length, 2);
});

test("question reminders stop when disabled and skip access prompts", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const current = { ...settings, waitingSeconds: 0, questionReminderMinutes: 5, ntfy: { ...settings.ntfy, enabled: false } };
  const shown: string[] = [];
  const n = new Notifier(() => current, { desktop: (note) => (shown.push(note.title), true) });
  t.after(() => n.close());

  n.onConversationEvent("c1", () => "Build", ev({ type: "question", questionId: "q1", question: "Continue?" }), () => undefined);
  n.onConversationEvent("c2", () => "Project", ev({ type: "question", questionId: "q2", question: "Grant access?", kind: "access" }), () => undefined);
  t.mock.timers.tick(1);
  assert.equal(shown.length, 2);
  t.mock.timers.tick(300_000);
  assert.equal(shown.length, 3);

  current.questionReminderMinutes = 0;
  t.mock.timers.tick(300_000);
  assert.equal(shown.length, 3);
});

test("a waiting note is marked answered, opens the chat, and a stopped run is not called Done", async () => {
  const n = new Notifier(() => ({ ...settings, waitingSeconds: 0, desktop: false }), { fetch: (async () => new Response("")) as unknown as typeof fetch });
  n.onConversationEvent("c9", () => "x", ev({ type: "status", status: "running" }), () => undefined);
  n.onConversationEvent("c9", () => "x", ev({ type: "approval_request", requestId: "r1", name: "run_command", preview: "git status" }), () => undefined);
  await new Promise((r) => setTimeout(r, 30));
  const waiting = n.sent.find((s) => s.title.startsWith("מחכה לך"))!;
  assert.equal(waiting.path, "#/c/c9", "the chat, where its card is");
  assert.equal(waiting.resolved, undefined);
  n.onConversationEvent("c9", () => "x", ev({ type: "approval_result", requestId: "r1", decision: "allow" }), () => undefined);
  assert.equal(waiting.resolved, "approved");
  n.onConversationEvent("c9", () => "x", ev({ type: "note", text: "Stopped." }), () => undefined);
  n.onConversationEvent("c9", () => "x", ev({ type: "status", status: "idle" }), () => undefined);
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 10));
  assert.ok(!n.sent.some((s) => s.title.startsWith("Done")), "stopped by the user: no Done");
  n.close();
});

/** A helper run as HelperRuns reports it, with its chat. */
const helperRun = (over: Record<string, unknown> = {}) =>
  ({ id: "h-1", chatId: "c1", kind: "research", title: "find the docs", model: "Qwen3-4B", state: "done", queuedAt: 0, startedAt: 0, endedAt: 120_000, step: 3, maxSteps: 8, steps: [], background: true, usage: { input: 12_000, output: 800, cached: 0, calls: 3, estimated: false }, ...over }) as import("@kesher/shared").HelperRunInfo & { chatId: string };

test("a background sub-agent that ends notifies with a tap to its chat at that helper; the Agents switch turns it off", async () => {
  const sent: Array<{ title: string; body: string; path?: string }> = [];
  let agents = true;
  const n = new Notifier(() => ({ ...settings, agents, minSeconds: 60, ntfy: { ...settings.ntfy, enabled: false } }), { desktop: (x) => (sent.push(x), true) });
  n.onHelperEnd(helperRun(), "Unity chat");
  await waitFor(async () => sent.length > 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.title, "Sub-agent done: find the docs");
  assert.equal(sent[0]!.path, "#/c/c1/h/h-1");
  assert.match(sent[0]!.body, /Unity chat · Qwen3-4B · after 2 min · 12\.8k tokens/);
  // A foreground helper is part of the chat's answer; a stopped or short one says nothing; Agents off: nothing.
  n.onHelperEnd(helperRun({ background: false }), "Unity chat");
  n.onHelperEnd(helperRun({ state: "stopped" }), "Unity chat");
  n.onHelperEnd(helperRun({ endedAt: 5_000 }), "Unity chat");
  agents = false;
  n.onHelperEnd(helperRun({ state: "failed", error: "boom" }), "Unity chat");
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(sent.length, 1);
});

test("a Hebrew chat's sub-agent notification is in Hebrew; a failure says why", async () => {
  const sent: Array<{ title: string; body: string }> = [];
  const n = new Notifier(() => ({ ...settings, agents: true, ntfy: { ...settings.ntfy, enabled: false } }), { desktop: (x) => (sent.push(x), true) });
  n.onHelperEnd(helperRun({ state: "failed", error: "Took longer than 10 min, so it was stopped.", title: "חפש את המסמכים" }), "צ׳אט");
  await waitFor(async () => sent.length > 0);
  assert.equal(sent[0]!.title, "סוכן משנה נכשל: חפש את המסמכים");
  assert.match(sent[0]!.body, /Took longer than 10 min/);
});

test("a sub-agent that waits notifies after the wait, once; an answer before that sends nothing", async () => {
  const sent: Array<{ title: string; path?: string; ref?: string }> = [];
  const n = new Notifier(() => ({ ...settings, agents: true, waitingSeconds: 0, ntfy: { ...settings.ntfy, enabled: false } }), { desktop: (x) => (sent.push(x), true) });
  n.onHelperAsk(helperRun({ state: "asking" }), "Unity chat");
  n.onHelperAsk(helperRun({ state: "asking" }), "Unity chat");
  await waitFor(async () => sent.length > 0);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.title, "A sub-agent waits for you: find the docs");
  assert.equal(sent[0]!.path, "#/c/c1/h/h-1");
  n.onHelperAnswered({ id: "h-1", state: "running" });
  assert.equal(n.sent.at(-1)!.resolved, "answered");
  // Answered before the delay: no note at all.
  const slow = new Notifier(() => ({ ...settings, agents: true, waitingSeconds: 60 }), { desktop: (x) => (sent.push(x), true) });
  slow.onHelperAsk(helperRun({ id: "h-2", state: "asking" }), "Unity chat");
  slow.onHelperAnswered({ id: "h-2", state: "running" });
  assert.equal(slow.sent.length, 0);
});

test("a browser approval: no note while a screen shows it, one naming the site when none does", async () => {
  const posts: string[] = [];
  let shown = true;
  const n = new Notifier(() => ({ ...settings, waitingSeconds: 0, includeText: true }), {
    watching: () => shown,
    fetch: (async (_url: string, init: RequestInit) => (posts.push(String(init.body)), new Response("{}"))) as unknown as typeof fetch,
  });
  const control = { kind: "browser" as const, site: "mail.example.com", target: 'button "Send"', verb: "click", why: ["manual"], expiresAt: new Date(Date.now() + 300_000).toISOString() };
  n.onConversationEvent("c1", () => "Mail", ev({ type: "approval_request", requestId: "r1", callId: "x", name: "browser_click", input: {}, preview: "Click", control }), () => undefined);
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(posts.length, 0);
  shown = false;
  n.onConversationEvent("c1", () => "Mail", ev({ type: "approval_request", requestId: "r2", callId: "y", name: "browser_click", input: {}, preview: "Click", control }), () => undefined);
  await waitFor(async () => posts.length > 0);
  assert.equal(posts.length, 1);
  // Hebrew by default (the phone did not say English): the site and the 5-minute rule are named.
  assert.match(posts[0]!, /mail\.example\.com.*5 דקות/);
  n.close();
});

test("big downloads: a note for done and failed ones of 200 MB and up, none for small ones or when off", async () => {
  const MB = 1024 ** 2;
  const done = downloadNote({ label: "org/repo · sub/model-Q4.gguf", status: "done", received: 4000 * MB, total: 4000 * MB });
  assert.equal(done?.title, "ההורדה הסתיימה / Download finished: model-Q4.gguf");
  assert.equal(done?.path, "#/models");
  const failed = downloadNote({ label: "org/repo · model.gguf", status: "failed", received: 10 * MB, total: 5000 * MB, error: "HTTP 401", errorKind: "auth" });
  assert.match(failed?.title ?? "", /^ההורדה נכשלה \/ Download failed: model\.gguf — /);
  assert.equal(failed?.body, "HTTP 401");
  // Small, still running or cancelled: nothing. Unknown size uses what was received.
  assert.equal(downloadNote({ label: "a · b.bin", status: "done", received: 199 * MB, total: 199 * MB }), undefined);
  assert.equal(downloadNote({ label: "a · b.bin", status: "downloading", received: 900 * MB, total: 900 * MB }), undefined);
  assert.equal(downloadNote({ label: "a · b.bin", status: "cancelled", received: 900 * MB }), undefined);
  assert.notEqual(downloadNote({ label: "a · b.bin", status: "done", received: 200 * MB }), undefined);
  // Through the notifier: sent to the computer, and nothing with the setting off.
  const shown: string[] = [];
  const on = new Notifier(() => ({ ...settings, bigDownloads: true }), { desktop: (x) => (shown.push(x.title), true) });
  on.onDownload({ id: "1", label: "a · b.bin", status: "done", received: 300 * MB, total: 300 * MB });
  await waitFor(async () => shown.length > 0);
  assert.deepEqual(shown, ["ההורדה הסתיימה / Download finished: b.bin"]);
  const off = new Notifier(() => ({ ...settings, bigDownloads: false }), { desktop: (x) => (shown.push(x.title), true) });
  off.onDownload({ id: "2", label: "a · c.bin", status: "done", received: 300 * MB, total: 300 * MB });
  // flake-scan-ok: absence, nothing to poll for
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(shown.length, 1);
  on.close();
  off.close();
});

test("an inbox agent run is not announced as Done (the inbox sends its own end notice)", async () => {
  const { isInboxRunTitle } = await import("./notify.js");
  assert.equal(isInboxRunTitle("◈ OpenCode Go · Muse-parity asset pipelines"), true);
  assert.equal(isInboxRunTitle("👻 GhostCLI · Phone mirror of every overlay piece"), true);
  assert.equal(isInboxRunTitle("✧ Gemini code · Fix a label"), true);
  assert.equal(isInboxRunTitle("Fix the login page"), false);
  assert.equal(isInboxRunTitle("About 👻 GhostCLI · notes"), false);
});

test("a scheduled run's end tells the phone with a short redacted excerpt, however short the run, and records it", async () => {
  const delivered: Array<{ title: string; body: string }> = [];
  const ended: Array<[string, string, string | undefined]> = [];
  const n = new Notifier(() => ({ ...settings, minSeconds: 600, includeText: true }), {
    app: { deliver: async (m) => (delivered.push({ title: m.title, body: m.body }), true), hasReceivers: () => true },
  });
  n.onScheduledEnd = (c, excerpt, error) => ended.push([c, excerpt, error]);
  n.scheduledRun("c1");
  n.onConversationEvent("c1", () => "Morning news", ev({ type: "status", status: "running" }), () => undefined);
  const answer = `Top story: ${"a very long headline ".repeat(20)} saved to C:\\Users\\dana\\news.md with key sk-abcdef1234567890`;
  n.onConversationEvent("c1", () => "Morning news", ev({ type: "status", status: "idle" }), () => answer);
  await waitFor(async () => delivered.length > 0);
  assert.equal(delivered.length, 1);
  assert.ok(delivered[0]!.body.length <= 120 && delivered[0]!.body.startsWith("Top story:") && delivered[0]!.body.endsWith("…"), delivered[0]!.body);
  assert.doesNotMatch(delivered[0]!.body, /sk-abc|dana/);
  assert.equal(ended.length, 1);
  assert.equal(ended[0]![0], "c1");
  assert.ok(ended[0]![1].length <= 200 && !ended[0]![2]);
  // The next, ordinary short run is not a scheduled one.
  n.onConversationEvent("c1", () => "Morning news", ev({ type: "status", status: "running" }), () => undefined);
  n.onConversationEvent("c1", () => "Morning news", ev({ type: "status", status: "idle" }), () => "x");
  assert.equal(ended.length, 1);
  n.close();
});

test("only what needs Roee reaches the phone: asks, research, marked notes; background work stays on the computer", async () => {
  const { phoneWorthy } = await import("./notify.js");
  assert.equal(phoneWorthy({}), false);
  assert.equal(phoneWorthy({ phone: true }), true);
  assert.equal(phoneWorthy({ question: "Run?" }), true);
  assert.equal(phoneWorthy({ actions: [{ label: "▶", path: "x" }] }), true);
  assert.equal(phoneWorthy({ kind: "research" }), true);
  assert.equal(phoneWorthy({ kind: "code" }), false);
});

test("onNote: a listener hears every sent note, including the phone-only ones, and can stop", async () => {
  const n = new Notifier(() => ({ ...settings, desktop: false }), {});
  const heard: string[] = [];
  const off = n.onNote((x) => heard.push(x.title));
  await n.send({ title: "one", body: "", computerOnly: true });
  await n.phone({ title: "two", body: "" });
  off();
  await n.send({ title: "three", body: "", computerOnly: true });
  assert.deepEqual(heard, ["one", "two"]);
});

test("What reaches the phone: a quiet category never reaches ntfy or the app, a switched-on one does, alerts always do", async () => {
  const posts: string[] = [];
  const app: PhoneMessage[] = [];
  const cats: Record<string, boolean> = {};
  const n = new Notifier(() => ({ ...settings, desktop: false, categories: cats }) as never, {
    fetch: (async (_url: string, init: RequestInit) => (posts.push(String((init.headers as Record<string, string>).Title)), new Response("{}"))) as unknown as typeof fetch,
    app: { deliver: async (m) => (app.push(m), false), hasReceivers: () => true },
  });
  // Quotas are quiet by default: still in this computer's list, never on the phone (even marked phone).
  await n.send({ title: "quota", body: "", phone: true, category: "quotas" });
  assert.equal(posts.length, 0);
  assert.equal(app.length, 0);
  assert.equal(n.sent.at(-1)?.title, "quota");
  // Approvals reach the phone by default; the app gets it in the pop-up channel.
  await n.send({ title: "approve", body: "", phone: true, category: "approvals" });
  assert.equal(posts.length, 1);
  assert.equal(app.at(-1)?.ch, "waiting");
  // Switched off: kept on the computer; switched on: a quiet category goes out.
  cats.approvals = false;
  cats.quotas = true;
  await n.send({ title: "approve2", body: "", phone: true, category: "approvals" });
  await n.send({ title: "quota2", body: "", category: "quotas" });
  assert.equal(posts.length, 2);
  // An untagged phone alert (a security or disk note) is never silenced by a switch.
  cats.smallTasks = false;
  await n.send({ title: "alert", body: "", phone: true });
  assert.equal(posts.length, 3);
  // A progress update follows its category too.
  cats.bigTasks = false;
  assert.equal(await n.phone({ title: "p", body: "", ref: "r", category: "bigTasks" }), false);
  assert.equal(app.filter((m) => m.title === "p").length, 0);
  n.close();
});

test("quiet hours keep the phone quiet except approvals; missing setting changes nothing", async () => {
  const allDay = { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "00:00" }] };
  const run = async (quietHours: unknown) => {
    const posts: string[] = [];
    const n = new Notifier(() => ({ ...settings, ...(quietHours ? { quietHours } : {}) }), { fetch: (async (_u: string, init: RequestInit) => (posts.push(String((init.headers as Record<string, string>).Title)), new Response("{}"))) as unknown as typeof fetch });
    await n.send({ title: "Done", body: "x", phone: true, category: "chats" });
    await n.send({ title: "Approve", body: "x", question: "ok?" });
    await n.send({ title: "Disk", body: "x", phone: true });
    await n.send({ title: "Test", body: "x", category: "chats", test: true });
    return posts;
  };
  assert.deepEqual(await run(undefined), ["Done", "Approve", "Disk", "Test"]);
  assert.deepEqual(await run({ ...allDay, enabled: false }), ["Done", "Approve", "Disk", "Test"]);
  assert.deepEqual(await run(allDay), ["Approve", "Disk", "Test"]);
});

test("Stop task on a running task's note: one-time, idempotent, off in quiet hours, gone when the task ends", async () => {
  const allDay = { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "00:00" }] };
  const run = (quietHours?: unknown) => {
    const got: PhoneMessage[] = [];
    const stops: string[] = [];
    let running = true;
    const n = new Notifier(() => ({ ...settings, desktop: false, ...(quietHours ? { quietHours } : {}) }), { lang: () => "en", app: { deliver: async (m) => (got.push(m), true), hasReceivers: () => true } });
    // The same guard build-inbox.ts has: only a task that runs now is stopped.
    n.stopTask = async (id) => (running ? (stops.push(id), (running = false), true) : false);
    const progress = () => n.phone({ title: "Task t1", body: "40%", ref: "agy-t1", path: "#/task-inbox/t1", tags: ["inbox_tray"], category: "bigTasks", progress: { v: 4, max: 10 }, stopTask: "t1" });
    return { n, got, stops, progress };
  };
  const a = run();
  await a.progress();
  const m = a.got[0]!;
  assert.deepEqual(m.actions!.map((x) => x.label), ["Stop task"]);
  assert.match(m.actions![0]!.path, /^api\/quick-stop\/[\w-]{32}$/);
  assert.equal(m.ttl, 15 * 60_000);
  // The watch gets a card with a held Stop button (any channel, not only "waiting").
  assert.deepEqual(m.wear?.buttons.map((b) => [b.kind, b.hold]), [["stop", true]]);
  // A second progress note keeps the same code (a watch may be holding it).
  await a.progress();
  assert.equal(a.got[1]!.actions![0]!.path, m.actions![0]!.path);
  const code = m.actions![0]!.path.split("/").pop()!;
  assert.equal(await a.n.quickAsk("quick-stop", code), "ok");
  assert.deepEqual(a.stops, ["t1"]);
  assert.equal(await a.n.quickAsk("quick-stop", code), "answered", "a second tap changes nothing");
  assert.equal(await a.n.quickAsk("quick-run", code), "gone", "the code works only on its own route");
  // The task's last note takes the button away and clears the watch's card.
  const b = run();
  await b.progress();
  await b.n.send({ title: "Done", body: "x", ref: "agy-t1", phone: true, category: "bigTasks" });
  assert.deepEqual(b.got.at(-2), { t: "clear", id: "agy-t1" });
  const used = b.got[0]!.actions![0]!.path.split("/").pop()!;
  assert.equal(await b.n.quickAsk("quick-stop", used), "answered", "ended: the old button is void");
  // A task that stopped on its own: the tap is told "already answered" and nothing is stopped.
  const c = run();
  await c.progress();
  c.n.stopTask = async () => false;
  assert.equal(await c.n.quickAsk("quick-stop", c.got[0]!.actions![0]!.path.split("/").pop()!), "answered");
  // Quiet hours hold the progress note (and its button) back; an approval still passes.
  const q = run(allDay);
  assert.equal(await q.progress(), false);
  assert.equal(q.got.length, 0);
  const quietAsk = new Notifier(() => ({ ...settings, desktop: false, waitingSeconds: 0, quietHours: allDay }), { lang: () => "en", publicUrl: () => "https://abc.trycloudflare.com", decide: async () => true, app: { deliver: async (m) => (q.got.push(m), true), hasReceivers: () => true } });
  quietAsk.onConversationEvent("c9", () => "Build", ev({ type: "approval_request", requestId: "r9", callId: "x", name: "run_command", input: {}, preview: "npm test", reason: "Runs a command." }), () => undefined);
  await waitFor(async () => q.got.length > 0);
  assert.deepEqual(q.got.map((x) => x.id), ["c9"], "an approval still passes");
  quietAsk.close();
  // No stop handler: no button.
  const d = run();
  d.n.stopTask = undefined;
  await d.progress();
  assert.equal(d.got[0]!.actions, undefined);
});
