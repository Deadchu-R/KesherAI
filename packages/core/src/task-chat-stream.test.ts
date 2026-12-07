import { test } from "node:test";
import assert from "node:assert/strict";
import { TASK_CHAT_LIMITS, type TaskChatAnswer } from "@kesher/shared";
import { LOCAL_PARTIAL_MS, localPartialPacer, streamTaskChat, type TaskChatStreamEvent } from "./task-chat-stream.js";

const answer: TaskChatAnswer = { chatId: "c1", kind: "reply", text: "Done." };

test("localPartialPacer sends a grown text once the gap passed", () => {
  let t = 1000;
  const pace = localPartialPacer(() => t);
  assert.equal(pace("Hel"), "Hel");
  assert.equal(pace("Hello"), undefined, "too soon");
  t += LOCAL_PARTIAL_MS;
  assert.equal(pace("Hello"), "Hello");
  t += LOCAL_PARTIAL_MS;
  assert.equal(pace("Hello"), undefined, "did not grow");
  assert.equal(pace("   "), undefined);
  assert.equal(pace("x".repeat(TASK_CHAT_LIMITS.replyChars + 50))?.length, TASK_CHAT_LIMITS.replyChars);
});

test("streamTaskChat sends paced partials, then the answer last", async () => {
  let t = 0;
  const events: TaskChatStreamEvent[] = [];
  let late: ((s: string) => void) | undefined;
  await streamTaskChat((e) => events.push(e), async (onPartial) => {
    onPartial("Look");
    onPartial("Looking");
    t += LOCAL_PARTIAL_MS;
    onPartial("Looking at it");
    late = onPartial;
    return answer;
  }, { now: () => t });
  t += LOCAL_PARTIAL_MS;
  late?.("Looking at it, later");
  assert.deepEqual(events, [{ partial: "Look" }, { partial: "Looking at it" }, { answer }]);
});

test("streamTaskChat turns a failure into an error event", async () => {
  const events: TaskChatStreamEvent[] = [];
  await streamTaskChat((e) => events.push(e), async () => {
    throw new Error("The chat model is not loaded.");
  });
  assert.deepEqual(events, [{ error: "The chat model is not loaded." }]);
});

test("streamTaskChat hands the page's signal to the run and sends nothing once the page closed", async () => {
  const events: TaskChatStreamEvent[] = [];
  const page = new AbortController();
  let seen: AbortSignal | undefined;
  await streamTaskChat((e) => events.push(e), async (onPartial, signal) => {
    seen = signal;
    onPartial("Writ");
    page.abort();
    onPartial("Writing more");
    throw new Error("aborted");
  }, { signal: page.signal, now: () => 0 });
  assert.equal(seen, page.signal);
  assert.deepEqual(events, [{ partial: "Writ" }], "nothing after the close, not even the error");

  let ran = false;
  await streamTaskChat((e) => events.push(e), async () => {
    ran = true;
    return answer;
  }, { signal: page.signal });
  assert.equal(ran, false, "a page closed before the start runs nothing");
});
