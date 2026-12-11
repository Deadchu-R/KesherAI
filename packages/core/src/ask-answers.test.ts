import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { AskAnswers, answerKindOf, answerRecordOf } from "./ask-answers.js";
import { Notifier, chatAskButtons, inboxAskButtons } from "./notify.js";
import type { PhoneMessage } from "./phone-push.js";
import { watchNotifyTools } from "./watch-notify-test-tool.js";
import { waitFor } from "./test-util.js";

const settings = { ntfy: { enabled: true, server: "https://ntfy.example", topic: "kesher-abc" }, desktop: false, minSeconds: 0, includeText: false, waiting: true, approveButtons: true, waitingSeconds: 0 } as never;

test("answer kinds and records: no step text, only the safe title and risk", () => {
  assert.equal(answerKindOf({ route: "quick-approve", convId: "c", requestId: "r", decision: "allow" }), "approve");
  assert.equal(answerKindOf({ route: "quick-approve", convId: "c", requestId: "r", decision: "deny" }), "deny");
  assert.equal(answerKindOf({ route: "quick-run", requestId: "a" }), "run");
  assert.equal(answerKindOf({ route: "quick-cancel", requestId: "a" }), "not-now");
  assert.equal(answerKindOf({ route: "quick-answer", convId: "c", questionId: "q", text: "secret words" }), "answer");
  assert.equal(answerKindOf({ route: "quick-stop", taskId: "t" }), "stop");
  const r = answerRecordOf({ route: "quick-answer", convId: "c", questionId: "q", text: "secret words" }, { title: "Pick one", risk: "high" }, { via: "watch", device: "Pixel" }, true);
  assert.deepEqual(r, { kind: "answer", via: "watch", device: "Pixel", risk: "high", title: "Pick one", ok: true });
  assert.ok(!JSON.stringify(r).includes("secret"), "an answer's words are never kept");
});

test("the log keeps the last answers in its file and reads them back after a restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ask-answers-"));
  try {
    const file = join(dir, "ask-answers.json");
    let now = 5_000_000;
    const log = new AskAnswers(file, () => now);
    await log.record({ kind: "approve", via: "watch", risk: "normal", title: "Run tests", ok: true });
    now += 1000;
    await log.record({ kind: "deny", via: "ntfy", risk: "high", title: "y".repeat(300), ok: false });
    const again = new AskAnswers(file, () => now);
    const list = await again.recent();
    assert.deepEqual(list.map((r) => [r.kind, r.via, r.at]), [["deny", "ntfy", 5_001_000], ["approve", "watch", 5_000_000]]);
    assert.equal(list[0]!.title.length, 80);
    assert.ok((await readFile(file, "utf8")).startsWith("["));
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test("a press of an ask's button is logged with where it came from; a second press is not", async () => {
  const dir = await mkdtemp(join(tmpdir(), "ask-answers-"));
  try {
    const app: PhoneMessage[] = [];
    const ntfy: string[] = [];
    const answers = new AskAnswers(join(dir, "a.json"));
    const n = new Notifier(() => settings, {
      publicUrl: () => "https://abc.example",
      app: { deliver: async (m) => (app.push(m), true), hasReceivers: () => true },
      decide: async () => true,
      answers,
      fetch: (async (_u: string, init: RequestInit) => (ntfy.push(String(init.body)), new Response("{}"))) as unknown as typeof fetch,
    });
    const approval = { type: "approval_request", requestId: "r1", callId: "c", name: "run_command", input: {}, preview: "rm -rf build", reason: "Runs a command." } as never;
    await n.ask({ kind: "approve", ref: "c1", title: "Needs your approval", body: "", question: "Delete the build folder at /home/someone/x", path: "#/c/c1", buttons: chatAskButtons("c1", approval, "en"), risk: "high" });
    const deny = app[0]!.actions!.find((a) => a.path.endsWith("d=deny"))!;
    const code = /quick-approve\/([\w-]{32})/.exec(deny.path)![1]!;
    assert.equal(await n.quickAsk("quick-approve", code, "deny", { via: "watch", device: "Pixel" }), "ok");
    assert.equal(await n.quickAsk("quick-approve", code, "deny", { via: "phone" }), "answered");
    await waitFor(async () => (await n.answersRecent()).length === 1);
    const [r] = await n.answersRecent();
    assert.equal(r!.kind, "deny");
    assert.equal(r!.via, "watch");
    assert.equal(r!.device, "Pixel");
    assert.equal(r!.risk, "high");
    assert.ok(!r!.title.includes("/home/someone"), "the title is the safe question line");
    n.close();

    // ntfy's buttons name themselves, so the log can tell them apart.
    const n2 = new Notifier(() => settings, { publicUrl: () => "https://abc.example", answers, fetch: (async (_u: string, init: RequestInit) => (ntfy.push(String(init.body)), new Response("{}"))) as unknown as typeof fetch });
    n2.runAnswer = async () => true;
    await n2.ask({ kind: "run", ref: "a1", title: "Run?", body: "", question: "Fix the hub page", path: "#/task-inbox", buttons: inboxAskButtons("a1", "en") });
    const sent = JSON.parse(ntfy.at(-1)!) as { actions: Array<{ url: string }> };
    assert.match(sent.actions[0]!.url, /\/api\/quick-run\/[\w-]{32}\?via=ntfy$/);
    n2.close();
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 });
  }
});

test("device_answers_status: read only, lists the answers and opens the watch card", async () => {
  const tools = watchNotifyTools({ now: () => 7, answers: async () => [{ at: Date.UTC(2026, 11, 11, 9, 30), kind: "approve", via: "watch", risk: "normal", title: "Run tests", ok: true }] });
  const tool = tools.find((t) => t.spec.name === "device_answers_status")!;
  assert.equal(tool.risk, "read");
  const r = (await tool.run({}, {} as never)) as { output: string; surface: unknown };
  assert.match(r.output, /Approved from the watch: Run tests/);
  assert.deepEqual(r.surface, { kind: "watch-notify-test", data: { at: 7, answers: true } });
  const empty = (await watchNotifyTools().find((t) => t.spec.name === "device_answers_status")!.run({}, {} as never)) as { output: string };
  assert.match(empty.output, /No asks/);
});

test("GET /api/notifications/answers: only this computer or a paired device", async () => {
  const { notificationRoutes } = await import("./routes/notifications.js");
  const app = Fastify();
  const n = new Notifier(() => settings, {});
  await notificationRoutes(app, { notifier: n, config: { notifications: settings } } as never);
  const far = await app.inject({ method: "GET", url: "/api/notifications/answers", remoteAddress: "203.0.113.9" });
  assert.equal(far.statusCode, 403);
  const near = await app.inject({ method: "GET", url: "/api/notifications/answers" });
  assert.deepEqual(near.json(), { answers: [] });
  await app.close();
  n.close();
});
