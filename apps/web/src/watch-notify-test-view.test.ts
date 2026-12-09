import { test } from "node:test";
import assert from "node:assert/strict";
import { STEP_TITLES, WATCH_NOTIFY_TEST_KIND, shouldPoll, stepRows, stepText, watchTestFromResult, type TestView } from "./watch-notify-test-view.js";
import { BUILT_IN } from "./surfaces.js";

const view = (over: Partial<TestView> = {}): TestView => ({ id: "watchtest-1", sendAt: 1, queued: { state: "ok", code: "queued" }, phone: { state: "ok", code: "app" }, bridged: { state: "fail", code: "watch-permission" }, done: true, ...over });

test("three rows with the step titles and the sentence for each code, in Hebrew and English", () => {
  const en = stepRows(view(), false);
  assert.deepEqual(en.map((r) => r.title), STEP_TITLES.map((t) => t[1]));
  assert.deepEqual(en.map((r) => r.state), ["ok", "ok", "fail"]);
  assert.match(en[2]!.text, /Settings > Apps > KesherAI > Notifications/);
  const he = stepRows(view(), true);
  assert.match(he[2]!.text, /[֐-׿]/);
  assert.match(he[0]!.title, /^1\./);
});

test("every code the computer can send has both texts; an unknown code shows as waiting, never blank", () => {
  const codes = ["delayed", "queued", "waiting", "send-error", "not-sent", "app", "ntfy-only", "no-phone", "no-report", "phone-permission", "channel-off", "no-watch", "watch-permission", "card", "card-seen", "card-silent", "bridged"];
  for (const code of codes) {
    assert.match(stepText({ state: "ok", code }, true), /[֐-׿]/, code);
    assert.match(stepText({ state: "ok", code }, false), /[A-Za-z]/, code);
  }
  assert.equal(stepText({ state: "wait", code: "from-the-future" }, false), "Waiting…");
});

test("polls only while a step is waiting", () => {
  assert.equal(shouldPoll(undefined), false);
  assert.equal(shouldPoll(view({ done: false })), true);
  assert.equal(shouldPoll(view()), false);
});

test("the tool's step opens the watch-notify-test item; other steps and bad data do not", () => {
  const extra = { surface: { kind: WATCH_NOTIFY_TEST_KIND, data: { at: 5 } } };
  assert.deepEqual(watchTestFromResult("watch_notification_test", true, extra), { kind: WATCH_NOTIFY_TEST_KIND, id: "watch-notify-test-5", title: "Watch notification test", data: JSON.stringify({ at: 5 }) });
  assert.equal(watchTestFromResult("watch_notification_test", false, extra), undefined);
  assert.equal(watchTestFromResult("other", true, extra), undefined);
  assert.equal(watchTestFromResult("watch_notification_test", true, { surface: { kind: WATCH_NOTIFY_TEST_KIND, data: { at: "x" } } }), undefined);
});

test("the surface is registered for its tool and editable from the phone", () => {
  const s = BUILT_IN.find((x) => x.id === "watch-notify-test");
  assert.ok(s);
  assert.deepEqual(s.tools, ["watch_notification_test"]);
  assert.equal(s.phone, "edit");
});
