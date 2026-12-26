import assert from "node:assert/strict";
import { test } from "node:test";
import { startVisiblePoll } from "./visible-poll.js";

/** A fake document: a settable `hidden` flag and a visibilitychange listener list. */
function fakeDocument() {
  const listeners = new Set<() => void>();
  return {
    hidden: false,
    addEventListener: (type: string, fn: () => void) => {
      if (type === "visibilitychange") listeners.add(fn);
    },
    removeEventListener: (type: string, fn: () => void) => {
      if (type === "visibilitychange") listeners.delete(fn);
    },
    fire: () => listeners.forEach((fn) => fn()),
    count: () => listeners.size,
  };
}

test("visible-poll: calls on visible ticks, skips hidden ticks, refreshes on visible, cleans up", () => {
  const doc = fakeDocument();
  const realDocument = globalThis.document;
  const realSetInterval = globalThis.setInterval;
  const realClearInterval = globalThis.clearInterval;
  let tick: (() => void) | undefined;
  let cleared = false;
  // @ts-expect-error fake document for the test
  globalThis.document = doc;
  globalThis.setInterval = ((fn: () => void) => {
    tick = fn;
    return 1;
  }) as typeof setInterval;
  globalThis.clearInterval = (() => {
    cleared = true;
  }) as typeof clearInterval;
  try {
    let calls = 0;
    const stop = startVisiblePoll(() => void calls++, 1000);
    assert.equal(calls, 0, "no call at once, like setInterval");
    assert.equal(doc.count(), 1, "listener registered");

    tick!();
    assert.equal(calls, 1, "visible tick calls");

    doc.hidden = true;
    tick!();
    assert.equal(calls, 1, "hidden tick skipped");

    doc.hidden = false;
    doc.fire();
    assert.equal(calls, 2, "becoming visible refreshes once");

    stop();
    assert.equal(cleared, true, "timer cleared");
    assert.equal(doc.count(), 0, "listener removed");
  } finally {
    globalThis.document = realDocument;
    globalThis.setInterval = realSetInterval;
    globalThis.clearInterval = realClearInterval;
  }
});
