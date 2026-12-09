import { test } from "node:test";
import assert from "node:assert/strict";
import type { AgentEvent } from "@kesher/shared";
import { AskCodes, askButtonPath, askLabel, askQuestionLine, inboxRunAnswer } from "./ask-note.js";
import { Notifier, chatAskButtons, inboxAskButtons } from "./notify.js";
import type { PhoneMessage } from "./phone-push.js";
import { waitFor } from "./test-util.js";

const settings = { ntfy: { enabled: true, server: "https://ntfy.example", topic: "kesher-abc" }, desktop: false, minSeconds: 0, includeText: false, waiting: true, approveButtons: true, waitingSeconds: 0 } as never;

const approval = (over: Record<string, unknown> = {}) => ({ type: "approval_request", requestId: "r1", callId: "c", name: "run_command", input: {}, preview: "rm -rf build", reason: "Runs a command.", ...over }) as Extract<AgentEvent, { type: "approval_request" }>;
const question = (over: Record<string, unknown> = {}) => ({ type: "question", questionId: "q1", question: "Which one?", ...over }) as Extract<AgentEvent, { type: "question" }>;

test("ask buttons: which asks get which buttons, in the phone's language", () => {
  assert.deepEqual(chatAskButtons("c1", approval(), "he").map((b) => [b.label, b.action.route]), [["אשר", "quick-approve"], ["דחה", "quick-approve"]]);
  assert.deepEqual(chatAskButtons("c1", approval(), "en").map((b) => b.label), ["Approve", "Deny"]);
  assert.deepEqual(inboxAskButtons("a1", undefined).map((b) => [b.label, b.action.route]), [["▶ הרץ", "quick-run"], ["לא עכשיו", "quick-cancel"]], "Hebrew by default");
  assert.deepEqual(inboxAskButtons("a1", "en").map((b) => b.label), ["▶ Run", "Not now"]);
  const opts = chatAskButtons("c1", question({ options: ["Red", "Blue", "Green"] }), "en");
  assert.deepEqual(opts.map((b) => b.label), ["Red", "Blue", "Green"]);
  assert.deepEqual(opts[1]!.action, { route: "quick-answer", convId: "c1", questionId: "q1", text: "Blue" });
  assert.deepEqual(chatAskButtons("c1", question({ kind: "signin" }), "he").map((b) => [b.label, b.action.route === "quick-answer" && b.action.text]), [["המשך", "continue"], ["בטל", "cancel"]]);
  assert.equal(chatAskButtons("c1", question({ options: ["a", "b", "c", "d"] }), "he").length, 0, "more than 3: the chat shows them all");
  assert.equal(chatAskButtons("c1", question(), "he").length, 0, "a free answer: none");
  assert.equal(chatAskButtons("c1", question({ kind: "access", options: ["x"] }), "he").length, 0, "a folder ask: open the chat");
  assert.equal(chatAskButtons("c1", question({ items: [{ question: "a" }], options: ["x"] }), "he").length, 0);
  assert.equal(askLabel("run", "en"), "▶ Run");
});

test("ask codes: single use, only on their own route, voided together, and they expire", () => {
  let now = 1000;
  const codes = new AskCodes(() => now);
  const [allow, deny] = codes.issue("c1", [
    { route: "quick-approve", convId: "c1", requestId: "r1", decision: "allow" },
    { route: "quick-approve", convId: "c1", requestId: "r1", decision: "deny" },
  ]);
  assert.match(allow!, /^[\w-]{32}$/);
  assert.equal(askButtonPath({ route: "quick-approve", convId: "c1", requestId: "r1", decision: "deny" }, deny!), `api/quick-approve/${deny}?d=deny`);
  assert.equal(codes.take(allow!, "quick-run"), "gone", "a code works only on its own route");
  assert.equal(codes.take(allow!, "quick-approve", "deny"), "gone", "and only with its own decision");
  assert.deepEqual(codes.take(allow!, "quick-approve", "allow"), { action: { route: "quick-approve", convId: "c1", requestId: "r1", decision: "allow" } });
  assert.equal(codes.take(allow!, "quick-approve", "allow"), "answered", "used once");
  assert.equal(codes.take(deny!, "quick-approve", "deny"), "answered", "the other button of the same ask is void too");
  const [run] = codes.issue("a1", [{ route: "quick-run", requestId: "a1" }]);
  assert.equal(codes.close("a1"), true, "answered elsewhere");
  assert.equal(codes.take(run!, "quick-run"), "answered");
  const [late] = codes.issue("a2", [{ route: "quick-run", requestId: "a2" }]);
  now += 15 * 60_000 + 1;
  assert.equal(codes.take(late!, "quick-run"), "gone", "15 minutes at most");
  const [short] = codes.issue("a3", [{ route: "quick-run", requestId: "a3" }], 60 * 60_000);
  now += 15 * 60_000 + 1;
  assert.equal(codes.take(short!, "quick-run"), "gone", "a longer ask still gets 15 minutes");
  const [first] = codes.issue("c2", [{ route: "quick-run", requestId: "x" }]);
  codes.issue("c2", [{ route: "quick-run", requestId: "y" }]);
  assert.equal(codes.take(first!, "quick-run"), "answered", "a new ask in the same chat voids the old one");
});

test("the question line: one short line, without paths outside the project, keys or emails", () => {
  const home = "/home/someone";
  assert.equal(askQuestionLine("Fix  the\nhub   page", home), "Fix the hub page");
  const line = askQuestionLine("Read /home/someone/secret/notes.txt and C:\\Users\\x\\a.txt with key=abcd1234 sk-abcdefghijk ghp_abcdefghij1234 for me@example.com", home);
  assert.doesNotMatch(line, /someone|Users|notes\.txt|abcd1234|abcdefghijk|example\.com/);
  assert.match(askQuestionLine("Edit packages/core/src/notify.ts", home), /packages\/core\/src\/notify\.ts/, "a path in the project stays");
  assert.doesNotMatch(askQuestionLine(`token ${"a1".repeat(20)}`, home), /a1a1a1/);
  assert.ok(askQuestionLine("x".repeat(500), home).length <= 120);
  assert.match(askQuestionLine("~/Documents/plan.md", home), /^…$/);
});

/** A notifier with the phone app and ntfy, recording what each got. */
function harness(over: Record<string, unknown> = {}) {
  const app: PhoneMessage[] = [];
  const ntfy: Array<{ url: string; body: string }> = [];
  const decided: string[] = [];
  const answers: string[] = [];
  let appOn = true;
  const s = { ...(settings as object), ...over } as never;
  const n = new Notifier(() => s, {
    publicUrl: () => "https://abc.example",
    app: { deliver: async (m) => (appOn ? (app.push(m), true) : false), hasReceivers: () => appOn },
    decide: async (c, r, d) => (decided.push(`${c}/${r}/${d}`), true),
    answer: async (c, q, t) => (answers.push(`${c}/${q}/${t}`), true),
    fetch: (async (url: string, init: RequestInit) => (ntfy.push({ url, body: String(init.body) }), new Response("{}"))) as unknown as typeof fetch,
  });
  return { n, app, ntfy, decided, answers, phoneOff: () => (appOn = false) };
}

test("ask notification: the phone app gets the question even with include-text off; ntfy does not", async () => {
  const h = harness();
  const ev = approval({ purpose: "Deletes the build folder in /home/someone/x" });
  h.n.onConversationEvent("c1", () => "Build", ev, () => undefined);
  await waitFor(() => h.app.length >= 1);
  const m = h.app[0]!;
  assert.match(m.body!, /^run_command: Deletes the build folder in …\n/, "the question, with the outside path stripped");
  assert.equal(m.actions!.length, 2);
  const code = /quick-approve\/([\w-]{32})\?d=deny$/.exec(m.actions![1]!.path)![1]!;
  assert.equal(await h.n.quickAsk("quick-approve", code, "deny"), "ok");
  assert.deepEqual(h.decided, ["c1/r1/deny"]);
  assert.equal(await h.n.quickAsk("quick-approve", code, "deny"), "answered");
  h.n.close();

  // ntfy (the phone app is not there): no question text, and buttons only with "Approve / Deny buttons" on.
  for (const approveButtons of [true, false]) {
    const k = harness({ approveButtons });
    k.phoneOff();
    await k.n.ask({ kind: "choose", ref: "c2", title: "Waiting for you: Chat", body: "The agent asked you a question.", question: "Deploy to production now?", path: "#/c/c2", buttons: chatAskButtons("c2", question({ options: ["Yes", "No"] }), "en") });
    const sent = k.ntfy[0]!;
    assert.doesNotMatch(sent.body, /Deploy to production/);
    if (approveButtons) assert.deepEqual((JSON.parse(sent.body) as { actions: Array<{ label: string }> }).actions.map((a) => a.label), ["Yes", "No"]);
    else assert.equal(sent.url.endsWith("/kesher-abc"), true, "the plain form, without buttons");
  }
  // With include-text on, ntfy may carry it.
  const t = harness({ includeText: true });
  t.phoneOff();
  await t.n.ask({ kind: "run", ref: "a1", title: "Run?", body: "", question: "Fix the hub page", path: "#/task-inbox", buttons: [] });
  assert.match(t.ntfy[0]!.body, /Fix the hub page/);
});

test("ask notification: an ask_user option answers the chat; answered elsewhere clears the phone and voids the buttons", async () => {
  const h = harness();
  h.n.onConversationEvent("c1", () => "Chat", question({ options: ["Red", "Blue"] }), () => undefined);
  await waitFor(() => h.app.length >= 1);
  const m = h.app[0]!;
  assert.match(m.body!, /^Which one\?/);
  const blue = /quick-answer\/([\w-]{32})$/.exec(m.actions![1]!.path)![1]!;
  // Answered on the PC first: the phone's notification is cleared and the button says so.
  h.n.onConversationEvent("c1", () => "Chat", { type: "answer", questionId: "q1", text: "Red" } as AgentEvent, () => undefined);
  assert.ok(h.app.some((x) => x.t === "clear" && x.id === "c1"));
  assert.equal(await h.n.quickAsk("quick-answer", blue), "answered");
  assert.deepEqual(h.answers, []);
  // A fresh one, answered from the notification.
  h.n.onConversationEvent("c1", () => "Chat", question({ questionId: "q2", options: ["Red", "Blue"] }), () => undefined);
  await waitFor(() => !!h.app.at(-1)?.actions);
  const code = /quick-answer\/([\w-]{32})$/.exec(h.app.at(-1)!.actions![1]!.path)![1]!;
  assert.equal(await h.n.quickAsk("quick-answer", code), "ok");
  assert.deepEqual(h.answers, ["c1/q2/Blue"]);
  h.n.close();
});

test("ask notification: Run / Not now need the inbox's answer path, and go through it as the notification", async () => {
  const h = harness();
  await h.n.ask({ kind: "run", ref: "ask-a1", group: "a1", title: "Run?", body: "", question: "Task", path: "#/task-inbox", buttons: inboxAskButtons("a1", "he") });
  assert.equal(h.app[0]!.actions, undefined, "no answer path yet: no buttons");
  const calls: string[] = [];
  h.n.runAnswer = inboxRunAnswer({ answerMessage: async () => false, answerRun: async (r, d, by) => (calls.push(`${r}/${d}/${by}`), {}) }, () => undefined);
  await h.n.ask({ kind: "run", ref: "ask-a1", group: "a1", title: "Run?", body: "", question: "Task", path: "#/task-inbox", buttons: inboxAskButtons("a1", "he") });
  const [run, notNow] = h.app[1]!.actions!.map((a) => /quick-(?:run|cancel)\/([\w-]{32})$/.exec(a.path)![1]!);
  assert.equal(await h.n.quickAsk("quick-cancel", notNow!), "ok");
  assert.deepEqual(calls, ["a1/deny/notification"]);
  assert.equal(await h.n.quickAsk("quick-run", run!), "answered", "Not now used the ask");
  // A Run that cannot start is told, and still counts as the answer.
  const why: string[] = [];
  const answer = inboxRunAnswer({ answerMessage: async () => false, answerRun: async () => Promise.reject(new Error("Another task is running.")) }, (w) => void why.push(w));
  assert.equal(await answer("a2", "allow", "notification"), true);
  assert.deepEqual(why, ["Another task is running."]);
  h.n.askAnswered("a1");
  assert.ok(h.app.some((x) => x.t === "clear" && x.id === "ask-a1"));
  h.n.close();
});

test("ask codes: a live code is found while it has time left, never a used or a short one", () => {
  let now = 0;
  const codes = new AskCodes(() => now);
  const [c] = codes.issue("stop:t1", [{ route: "quick-stop", taskId: "t1" }]);
  assert.deepEqual(codes.live("stop:t1", 5 * 60_000), { code: c!, ms: 15 * 60_000 });
  assert.equal(askButtonPath({ route: "quick-stop", taskId: "t1" }, c!), `api/quick-stop/${c}`);
  assert.equal(askLabel("stop", "en"), "Stop task");
  now = 11 * 60_000;
  assert.equal(codes.live("stop:t1", 5 * 60_000), undefined, "under five minutes left: a new one is issued");
  assert.equal(codes.live("other", 0), undefined);
  assert.deepEqual(codes.take(c!, "quick-stop"), { action: { route: "quick-stop", taskId: "t1" } });
  assert.equal(codes.live("stop:t1", 0), undefined, "used");
});
