import { test } from "node:test";
import assert from "node:assert/strict";
import { cardReplacesBridge, isWatchAnswerPath, watchCardOf, WATCH_ACK_TTL_MS } from "./watch-card.js";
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

test("watchCardOf: a high-risk ask keeps its Approve on the card (the watch app holds), marked high", () => {
  const c = watchCardOf(ask({ risk: "high", actions: [{ label: "Approve", path: `api/quick-approve/${code}?d=allow`, watch: false }, { label: "Deny", path: `api/quick-approve/${code}?d=deny` }] }))!;
  assert.equal(c.risk, "high");
  assert.deepEqual(c.buttons.map((b) => b.kind), ["deny", "approve"]);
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
});
