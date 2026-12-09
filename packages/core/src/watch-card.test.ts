import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { cardReplacesBridge, isWatchAnswerPath, watchCardOf, WATCH_ACK_TTL_MS, WATCH_PATHS } from "./watch-card.js";
import { isWatchStatus, watchShortText, watchTasksText, watchStatusLine, type WatchStatusMessage } from "@kesher/shared";
import { phoneMessage, type PhoneMessage } from "./phone-push.js";

const code = "a".repeat(32);
const ask = (extra: Partial<PhoneMessage> = {}): PhoneMessage => ({
  t: "show",
  id: "c1",
  ch: "waiting",
  title: "Run a command?",
  q: "Delete the build folder?",
  actions: [
    { label: "Approve", path: `api/quick-approve/${code}?d=allow` },
    { label: "Deny", path: `api/quick-approve/${code}?d=deny` },
  ],
  ttl: 900_000,
  ...extra,
});

test("watchCardOf: Deny first and the default, Approve needs a hold, the card carries only the short fields", () => {
  const c = watchCardOf(ask(), 1000)!;
  assert.deepEqual(c.buttons.map((b) => [b.kind, b.hold]), [["deny", false], ["approve", true]]);
  assert.deepEqual([c.v, c.id, c.risk, c.expiresAt, c.q], [1, "c1", "normal", 901_000, "Delete the build folder?"]);
  assert.equal(Object.keys(c).includes("body"), false);
});

test("watchCardOf: a high-risk ask keeps its Approve on the phone: Deny only, phoneOnly, the page to open", () => {
  const c = watchCardOf(ask({ risk: "high", path: "#/chat/c1", actions: [{ label: "Approve", path: `api/quick-approve/${code}?d=allow`, watch: false }, { label: "Deny", path: `api/quick-approve/${code}?d=deny` }] }))!;
  assert.deepEqual([c.risk, c.phoneOnly, c.open], ["high", true, "#/chat/c1"]);
  assert.deepEqual(c.buttons.map((b) => b.kind), ["deny"]);
  // Even when the producer forgot `watch: false`, a high-risk yes never reaches the watch.
  const d = watchCardOf(ask({ risk: "high" }))!;
  assert.deepEqual([d.buttons.map((b) => b.kind), d.phoneOnly], [["deny"], true]);
  assert.equal(watchCardOf(ask({ risk: "high", actions: [{ label: "Approve", path: `api/quick-approve/${code}?d=allow` }] })), undefined, "no Deny left: no card");
});

test("watchCardOf: only an app page (#/…) is kept as the page to open", () => {
  assert.equal(watchCardOf(ask({ path: "https://evil.example/" }))!.open, undefined);
  assert.equal(watchCardOf(ask({ path: "#/chat/<script>" }))!.open, undefined);
  assert.equal(watchCardOf(ask({ path: "#/inbox" }))!.open, "#/inbox");
});

/** The shared Data Layer fixture (apps/android/wear/CONTRACT.md); the watch app's CardContractTest.kt reads the same. */
const contract = JSON.parse(readFileSync(new URL("../../../apps/android/wear/src/test/resources/watch-contract.json", import.meta.url), "utf8")) as {
  paths: Record<string, string>;
  openUrl: { path: string; url: string };
  answer: { id: string; path: string; json: string };
  cases: Array<{ name: string; now: number; message: PhoneMessage; card: unknown }>;
  status: { cases: Array<{ name: string; json: WatchStatusMessage }> };
};

test("contract: the message paths, the open link and the answer are the shared fixture's", () => {
  assert.deepEqual(contract.paths, { ...WATCH_PATHS });
  assert.equal(`kesherai://open?path=${encodeURIComponent(contract.openUrl.path)}`, contract.openUrl.url);
  assert.equal(new URL(contract.openUrl.url).searchParams.get("path"), contract.openUrl.path);
  assert.equal(JSON.stringify({ id: contract.answer.id, path: contract.answer.path }), contract.answer.json);
});

test("contract: every fixture message builds exactly the fixture's card", () => {
  for (const c of contract.cases) assert.deepEqual(watchCardOf(c.message, c.now), c.card, c.name);
});

test("contract: the status messages' words are the shared functions' words", () => {
  for (const c of contract.status.cases) {
    assert.equal(isWatchStatus(c.json), true, c.name);
    assert.equal(c.json.short, watchShortText(c.json), c.name);
    assert.equal(c.json.tasksShort, watchTasksText(c.json), c.name);
    assert.deepEqual(c.json.line, { he: watchStatusLine(c.json, "he"), en: watchStatusLine(c.json, "en") }, c.name);
  }
});

test("watchCardOf: Stop task on a task's note (any channel): a held button, never on a high-risk card, no other note gets a card", () => {
  const stop = { label: "Stop task", path: `api/quick-stop/${code}` };
  const c = watchCardOf({ t: "show", id: "agy-t1", ch: "downloads", title: "Task t1", ttl: 60_000, actions: [stop] }, 5)!;
  assert.deepEqual(c.buttons.map((b) => [b.kind, b.hold]), [["stop", true]]);
  assert.equal(c.expiresAt, 60_005);
  assert.equal(isWatchAnswerPath(stop.path), true);
  assert.equal(isWatchAnswerPath(`api/quick-stop/${code}x`), false);
  assert.equal(watchCardOf({ t: "show", id: "n1", ch: "done", title: "Done", actions: [{ label: "Run", path: `api/quick-run/${code}` }] }), undefined, "only an ask on the waiting channel, or a Stop");
  assert.equal(watchCardOf({ t: "show", id: "agy-t1", ch: "downloads", title: "T", risk: "high", actions: [stop] }), undefined, "a high-risk card keeps only its Deny: none here");
  const both = watchCardOf({ t: "show", id: "x", ch: "waiting", title: "T", actions: [stop, { label: "Not now", path: `api/quick-cancel/${code}` }] })!;
  assert.deepEqual(both.buttons.map((b) => b.kind), ["deny", "stop"], "Deny first");
});

test("watchCardOf: Run and Not now (inbox ask), a cancel answers no; anything else that says yes needs a hold", () => {
  const c = watchCardOf(ask({ actions: [{ label: "▶ Run", path: `api/quick-run/${code}` }, { label: "Not now", path: `api/quick-cancel/${code}` }] }))!;
  assert.deepEqual(c.buttons.map((b) => [b.label, b.kind, b.hold]), [["Not now", "deny", false], ["▶ Run", "approve", true]]);
});

test("watchCardOf: not an ask, no buttons, or no valid path gives no card; labels and text are cut", () => {
  assert.equal(watchCardOf({ t: "show", id: "x", ch: "done", title: "Done" }), undefined);
  assert.equal(watchCardOf({ ...ask(), actions: [] }), undefined);
  assert.equal(watchCardOf(ask({ actions: [{ label: "Go", path: "api/other/thing" }, { label: "Go", path: "https://evil.example/api/quick-run/" + code }] })), undefined);
  assert.equal(watchCardOf({ t: "clear", id: "x" }), undefined);
  const long = watchCardOf(ask({ title: "t".repeat(200), actions: [{ label: "L".repeat(50), path: `api/quick-run/${code}` }] }))!;
  assert.deepEqual([long.title.length, long.buttons[0]!.label.length], [60, 20]);
});

test("isWatchAnswerPath: only the one-time ask addresses", () => {
  assert.equal(isWatchAnswerPath(`/api/quick-approve/${code}?d=allow`), true);
  assert.equal(isWatchAnswerPath(`api/quick-install/${code}`), true);
  assert.equal(isWatchAnswerPath(`api/quick-approve/${code}?d=allow&x=1`), false);
  assert.equal(isWatchAnswerPath(`api/quick-run/short`), false);
  assert.equal(isWatchAnswerPath(`../api/quick-run/${code}`), false);
});

test("phoneMessage: an ask note carries its watch card; a plain note does not", () => {
  const n = { title: "Run?", body: "b", ref: "c9", tags: ["raised_hand"], priority: 4, question: "Go?", ttl: 900_000, actions: [{ label: "Approve", path: `api/quick-approve/${code}?d=allow` }, { label: "Deny", path: `api/quick-approve/${code}?d=deny` }] };
  const m = phoneMessage(n as never);
  assert.equal(m.wear?.id, "c9");
  assert.equal(phoneMessage({ title: "Done", body: "x" } as never).wear, undefined);
});

test("cardReplacesBridge: bridges unless the watch app acknowledged a card in the last 24 h, for a card only", () => {
  const now = 1_000_000_000_000;
  assert.equal(cardReplacesBridge(true, 0, now), false, "never seen: bridge");
  assert.equal(cardReplacesBridge(true, now - 1000, now), true, "recent ack: the app card replaces it");
  assert.equal(cardReplacesBridge(true, now - WATCH_ACK_TTL_MS, now), true);
  assert.equal(cardReplacesBridge(true, now - WATCH_ACK_TTL_MS - 1, now), false, "ack older than 24 h: bridge");
  assert.equal(cardReplacesBridge(false, now - 1000, now), false, "no card (done, research, code): always bridge");
  assert.equal(cardReplacesBridge(true, now + 5000, now), false, "clock skew: bridge");
  assert.equal(cardReplacesBridge(true, now - 1000, now, false), false, "the watch cannot show notifications: bridge (the 24 h hold was the lost-notification bug)");
  assert.equal(cardReplacesBridge(true, now - 1000, now, true), true);
});
