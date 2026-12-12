/**
 * The sync FFI contract tests, against the in-memory store: subscriptions, delta ingestion, the leak check and the
 * errors a malformed delta must produce — the same behaviour the native binding
 * (native/remote-capture/src/node/binding.rs, docs/SYNC_FFI.md) has to keep.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemorySync } from "./sync-ffi.js";

test("a delta appends messages, bumps seq and stores the hlc", () => {
  const sync = createMemorySync();
  const update = sync.applyDelta("t1", "H:1:1:alice", "a:hello\na:world");
  assert.equal(update.threadId, "t1");
  assert.equal(update.seq, 1);
  assert.equal(update.hlc, "H:1:1:alice");
  assert.deepEqual(update.messages, ["hello", "world"]);
  assert.equal(sync.threadCount(), 1);
});

test("a subscriber gets every update and unsubscribing brings the count back to 0", () => {
  const sync = createMemorySync();
  const seen: string[] = [];
  const sub = sync.subscribe("t1", (update) => seen.push(`${update.seq}:${update.messages.join(",")}`));
  assert.equal(sync.subscriptionCount(), 1);
  sync.applyDelta("t1", "H:1", "a:one");
  sync.applyDelta("t1", "H:2", "a:two");
  assert.deepEqual(seen, ["1:one", "2:one,two"]);
  assert.equal(sync.unsubscribe(sub), true);
  assert.equal(sync.unsubscribe(sub), false, "unsubscribing twice is safe");
  sync.applyDelta("t1", "H:3", "a:three");
  assert.deepEqual(seen, ["1:one", "2:one,two"], "an unsubscribed callback is not called again");
  assert.equal(sync.subscriptionCount(), 0, "the leak check: every subscription released");
});

test("an empty thread id follows every thread", () => {
  const sync = createMemorySync();
  const seen: string[] = [];
  sync.subscribe("", (update) => seen.push(update.threadId));
  sync.applyDelta("t1", "H:1", "a:one");
  sync.applyDelta("t2", "H:2", "a:two");
  assert.deepEqual(seen, ["t1", "t2"]);
});

test("a subscription for a thread that has no state yet receives its first delta", () => {
  const sync = createMemorySync();
  assert.equal(sync.threadState("t1"), null);
  let got: string[] | null = null;
  sync.subscribe("t1", (update) => (got = [...update.messages]));
  sync.applyDelta("t1", "H:1", "a:first");
  assert.deepEqual(got, ["first"]);
});

test("edit, delete and truncate operations", () => {
  const sync = createMemorySync();
  sync.applyDelta("t1", "H:1", "a:one\na:two\na:three");
  const edited = sync.applyDelta("t1", "H:2", "e:1:TWO\nd:0\nt:1");
  assert.deepEqual(edited.messages, ["TWO"]);
  assert.equal(edited.seq, 2);
});

test("a delta given as bytes matches the same delta given as text", () => {
  const sync = createMemorySync();
  const bytes = new TextEncoder().encode("a:hello\na:world");
  assert.deepEqual(sync.applyDelta("t1", "H:1", bytes).messages, ["hello", "world"]);
});

test("an empty delta changes nothing: no seq bump and no notification", () => {
  const sync = createMemorySync();
  sync.applyDelta("t1", "H:1", "a:one");
  let calls = 0;
  sync.subscribe("t1", () => (calls += 1));
  const update = sync.applyDelta("t1", "H:2", "");
  assert.equal(update.seq, 1, "seq did not move");
  assert.equal(update.hlc, "H:1", "the hlc was not replaced");
  assert.equal(calls, 0, "an empty delta notifies nobody");
});

test("a malformed delta throws and a thread it created is dropped again", () => {
  const sync = createMemorySync();
  assert.throws(() => sync.applyDelta("t1", "H:1", "a:ok\nx:boom"), /unknown operation/);
  assert.equal(sync.threadCount(), 0, "the failed call left no thread behind");
  sync.applyDelta("t1", "H:1", "a:kept");
  assert.throws(() => sync.applyDelta("t1", "H:2", "a:ok\nd:7"), /past the end/);
  assert.deepEqual(sync.threadState("t1")?.messages, ["kept"], "the thread keeps what it had");
});

test("a delta that is not UTF-8 throws", () => {
  const sync = createMemorySync();
  assert.throws(() => sync.applyDelta("t1", "H:1", new Uint8Array([0xff, 0xfe, 0xfd])));
});

test("a delta without a thread id throws", () => {
  const sync = createMemorySync();
  assert.throws(() => sync.applyDelta("", "H:1", "a:x"), /thread id/);
});

test("bad indices and bad operations are rejected, never parsed leniently", () => {
  const sync = createMemorySync();
  sync.applyDelta("t1", "H:1", "a:one");
  assert.throws(() => sync.applyDelta("t1", "H:2", "e:1x:two"), /bad index/);
  assert.throws(() => sync.applyDelta("t1", "H:2", "t:-1"), /bad index/);
  assert.throws(() => sync.applyDelta("t1", "H:2", "no-colon-here"), /unknown operation/);
});

test("threadState returns the current snapshot and reset releases everything", () => {
  const sync = createMemorySync();
  sync.applyDelta("t1", "H:1", "a:one");
  const snapshot = sync.threadState("t1");
  assert.equal(snapshot?.seq, 1);
  assert.deepEqual(snapshot?.messages, ["one"]);
  sync.subscribe("", () => undefined);
  sync.subscribe("t1", () => undefined);
  assert.equal(sync.reset(), 2);
  assert.equal(sync.subscriptionCount(), 0);
  assert.equal(sync.threadCount(), 0);
  assert.equal(sync.threadState("t1"), null);
});

test("the snapshot a subscriber gets is not shared with the store", () => {
  const sync = createMemorySync();
  let first: readonly string[] = [];
  sync.subscribe("t1", (update) => {
    if (first.length === 0) first = update.messages;
  });
  sync.applyDelta("t1", "H:1", "a:one");
  sync.applyDelta("t1", "H:2", "a:two");
  assert.deepEqual(first, ["one"], "an earlier update keeps its own messages");
});
