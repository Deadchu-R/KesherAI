import { test } from "node:test";
import assert from "node:assert/strict";
import { REPORT_WAIT_MS, WATCH_TEST_PREFIX, WatchTestTracker, cleanReport } from "./watch-notify-test.js";
import { Notifier } from "./notify.js";
import { phoneMessage, type PhoneMessage } from "./phone-push.js";
import { watchCardOf } from "./watch-card.js";
import { watchNotifyTools } from "./watch-notify-test-tool.js";

const id = `${WATCH_TEST_PREFIX}abc123`;
const clock = () => {
  let t = 1_000_000;
  return { now: () => t, move: (ms: number) => void (t += ms) };
};

test("steps: queued, then delivered to the phone, then bridged when the phone says it posted the note", () => {
  const c = clock();
  const tr = new WatchTestTracker(c.now);
  tr.start(id, 0);
  assert.deepEqual([tr.view(id)!.queued.state, tr.view(id)!.phone.state, tr.view(id)!.bridged.state], ["wait", "wait", "wait"]);
  tr.sent(id, ["app"]);
  assert.deepEqual(tr.view(id)!.queued, { state: "ok", code: "queued" });
  assert.deepEqual(tr.view(id)!.phone, { state: "ok", code: "app" });
  assert.equal(tr.view(id)!.done, false, "the phone has not reported yet");
  assert.ok(tr.report(id, { shown: true, permission: true, route: "bridge", watches: 1, watchNotif: null }));
  assert.deepEqual(tr.view(id)!.bridged, { state: "ok", code: "bridged" });
  assert.equal(tr.view(id)!.done, true);
});

test("each failure says what is wrong, in the order the path runs", () => {
  const c = clock();
  const tr = new WatchTestTracker(c.now);
  const run = (channels: string[], r?: Parameters<WatchTestTracker["report"]>[1]) => {
    const k = `${WATCH_TEST_PREFIX}${Math.random().toString(16).slice(2)}`;
    tr.start(k, 0);
    tr.sent(k, channels);
    if (r) tr.report(k, r);
    return tr.view(k)!;
  };
  assert.equal(run([]).phone.code, "no-phone", "no phone reached");
  assert.equal(run(["phone"]).phone.code, "ntfy-only", "only through ntfy: not the app, so no bridge");
  assert.equal(run(["phone"]).bridged.code, "not-sent");
  assert.equal(run(["app"], { shown: false, permission: false, route: "none", watches: 1 }).bridged.code, "phone-permission");
  assert.equal(run(["app"], { shown: false, permission: true, route: "bridge", watches: 1 }).bridged.code, "channel-off");
  assert.equal(run(["app"], { shown: true, permission: true, route: "bridge", watches: 0 }).bridged.code, "no-watch");
  assert.equal(run(["app"], { shown: true, permission: true, route: "card", watches: 1, watchNotif: false }).bridged.code, "watch-permission", "the lost-notification bug: a blocked watch");
  const failed = new WatchTestTracker(c.now);
  failed.start(id, 0);
  failed.sent(id, [], "boom");
  assert.deepEqual(failed.view(id)!.queued, { state: "fail", code: "send-error" });
  assert.equal(failed.view(id)!.done, true);
});

test("a silent phone or a silent watch turns into a fail after the wait, not before", () => {
  const c = clock();
  const tr = new WatchTestTracker(c.now);
  tr.start(id, 0);
  tr.sent(id, ["app"]);
  c.move(REPORT_WAIT_MS - 1);
  assert.equal(tr.view(id)!.bridged.state, "wait");
  c.move(2);
  assert.deepEqual(tr.view(id)!.bridged, { state: "fail", code: "no-report" }, "an old phone app never reports");
  // A card route: ok only when the watch app confirms.
  const k = `${WATCH_TEST_PREFIX}card`;
  tr.start(k, 0);
  tr.sent(k, ["app"]);
  tr.report(k, { shown: true, permission: true, route: "card", watches: 1, watchNotif: true });
  assert.deepEqual(tr.view(k)!.bridged, { state: "wait", code: "card" });
  tr.report(k, { seen: true });
  assert.deepEqual(tr.view(k)!.bridged, { state: "ok", code: "card-seen" }, "a later report adds to the first");
  const q = `${WATCH_TEST_PREFIX}quiet`;
  tr.start(q, 0);
  tr.sent(q, ["app"]);
  tr.report(q, { shown: true, permission: true, route: "card", watches: 1 });
  c.move(REPORT_WAIT_MS + 1);
  assert.equal(tr.view(q)!.bridged.code, "card-silent");
});

test("a delayed test waits for its time; unknown ids are refused; old tests are forgotten", () => {
  const c = clock();
  const tr = new WatchTestTracker(c.now);
  tr.start(id, 10);
  assert.deepEqual(tr.view(id)!.queued, { state: "wait", code: "delayed" });
  c.move(10_000);
  assert.deepEqual(tr.view(id)!.queued, { state: "wait", code: "queued" });
  assert.equal(tr.report("nope", { shown: true }), false);
  assert.equal(tr.view("nope"), undefined);
  c.move(31 * 60_000);
  tr.start("watchtest-new", 0);
  assert.equal(tr.view(id), undefined);
});

test("cleanReport keeps only known fields of the right type", () => {
  assert.deepEqual(cleanReport({ id: "x", shown: true, permission: "yes", route: "card", watches: 99, watchNotif: null, seen: true, extra: "<b>" }), { shown: true, route: "card", watches: 20, watchNotif: null, seen: true });
  assert.deepEqual(cleanReport({ route: "rm -rf", watches: -3, seen: false }), { watches: 0 });
  assert.equal(cleanReport(null), undefined);
  assert.equal(cleanReport("x"), undefined);
});

test("the test ask: a real waiting note with a card the watch can show, the probe id and one Got it button that works once", async () => {
  const got: PhoneMessage[] = [];
  const settings = { ntfy: { enabled: false, server: "https://ntfy.example", topic: "t" }, desktop: false, minSeconds: 0, includeText: false, waiting: true, approveButtons: true, categories: { approvals: false } };
  const n = new Notifier(() => settings as never, { app: { deliver: async (m: PhoneMessage) => (got.push(m), true), hasReceivers: () => true } as never });
  const channels = await n.ask({ kind: "run", ref: id, title: "KesherAI watch test", body: "x", question: "Did this reach your watch?", path: "#/settings/watch", buttons: [{ label: "Got it", action: { route: "quick-cancel", requestId: id } }], probe: id });
  assert.deepEqual(channels, ["app"], "sent even with the approvals category off: a test always goes");
  const m = got[0]!;
  assert.equal(m.ch, "waiting");
  assert.equal(m.probe, id);
  assert.equal(m.actions?.length, 1);
  const card = watchCardOf(m);
  assert.equal(card?.buttons[0]?.kind, "deny", "a plain button: one tap on the watch");
  assert.equal(phoneMessage({ title: "t", body: "b", probe: "bad id with spaces" }).probe, undefined, "a malformed probe id is never passed on");
  const path = m.actions![0]!.path;
  const code = /quick-cancel\/([\w-]{32})/.exec(path)![1]!;
  assert.equal(await n.quickAsk("quick-cancel", code), "ok");
  assert.equal(await n.quickAsk("quick-cancel", code), "answered", "once only: a second tap says already answered");
  n.close();
});

test("watch_notification_test: read only, sends nothing, opens the watch-notify-test card", async () => {
  const [tool] = watchNotifyTools({ now: () => 9 });
  assert.equal(tool!.spec.name, "watch_notification_test");
  assert.equal(tool!.risk, "read");
  const r = await tool!.run({}, {} as never);
  assert.deepEqual((r as { surface: unknown }).surface, { kind: "watch-notify-test", data: { at: 9 } });
});
