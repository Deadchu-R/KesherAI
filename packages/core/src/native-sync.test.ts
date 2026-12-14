/**
 * The sync binding loader's tests: every reason the native binding may be refused ends in the in-memory adapter, and
 * a checked binding is wrapped without changing the contract (packages/shared/src/sync-ffi.ts).
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import type { SyncUpdate } from "@kesher/shared";
import { loadSync, loadSyncBinding, syncAdapter, SYNC_FFI_VERSION, type SyncBinding } from "./native-sync.js";

/** A binding that behaves like the native one and records what it was given. */
function fakeBinding(version = SYNC_FFI_VERSION): {
  binding: SyncBinding;
  deltas: Buffer[];
  callbacks: Map<number, (error: Error | null, update: SyncUpdate) => void>;
} {
  const deltas: Buffer[] = [];
  const callbacks = new Map<number, (error: Error | null, update: SyncUpdate) => void>();
  let next = 1;
  const binding: SyncBinding = {
    syncApiVersion: () => version,
    subscribe: (_threadId, callback) => {
      const id = next;
      next += 1;
      callbacks.set(id, callback);
      return id;
    },
    unsubscribe: (subId) => callbacks.delete(subId),
    applyDelta: (threadId, hlc, delta) => {
      deltas.push(delta);
      return { threadId, seq: 1, hlc, messages: ["from-native"] };
    },
    threadState: () => null,
    subscriptionCount: () => callbacks.size,
    threadCount: () => 0,
    syncReset: () => {
      const released = callbacks.size;
      callbacks.clear();
      return released;
    },
  };
  return { binding, deltas, callbacks };
}

test("loadSyncBinding refuses every binding it cannot trust", () => {
  const { binding } = fakeBinding();
  assert.equal(loadSyncBinding(undefined, () => binding), undefined, "no file");
  assert.equal(
    loadSyncBinding("/x/addon.node", () => {
      throw new Error("bad file");
    }),
    undefined,
    "the loader throws",
  );
  assert.equal(loadSyncBinding("/x/addon.node", () => null), undefined, "not an object");
  const missing = fakeBinding().binding;
  delete (missing as Partial<SyncBinding>).threadState;
  assert.equal(loadSyncBinding("/x/addon.node", () => missing), undefined, "a function is missing");
  assert.equal(loadSyncBinding("/x/addon.node", () => fakeBinding(SYNC_FFI_VERSION + 1).binding), undefined, "another version");
  const brokenVersion: SyncBinding = { ...fakeBinding().binding, syncApiVersion: () => { throw new Error("boom"); } };
  assert.equal(loadSyncBinding("/x/addon.node", () => brokenVersion), undefined, "the version check throws");
});

test("loadSyncBinding accepts the binding that passes every check", () => {
  const { binding } = fakeBinding();
  assert.equal(loadSyncBinding("/x/addon.node", () => binding), binding);
});

test("loadSync falls back to the in-memory store whenever the binding is refused", () => {
  const missing = loadSync(undefined, () => fakeBinding().binding);
  assert.equal(missing.mode, "memory");
  const refused = loadSync("/x/addon.node", () => {
    throw new Error("bad file");
  });
  assert.equal(refused.mode, "memory");
  assert.deepEqual(refused.applyDelta("t1", "H:1", "a:x").messages, ["x"], "the fallback runs the same contract");
});

test("syncAdapter wraps a checked binding as the napi adapter", () => {
  const { binding, deltas, callbacks } = fakeBinding();
  const adapter = syncAdapter(binding);
  assert.equal(adapter.mode, "napi");

  const seen: string[] = [];
  const sub = adapter.subscribe("t1", (update) => seen.push(update.threadId));
  assert.equal(sub, 1);
  callbacks.get(1)?.(null, { threadId: "t1", seq: 1, hlc: "H:1", messages: ["a"] });
  assert.deepEqual(seen, ["t1"], "a callback without an error reaches the subscriber");
  callbacks.get(1)?.(new Error("native failed"), { threadId: "t1", seq: 2, hlc: "H:2", messages: ["a", "b"] });
  assert.deepEqual(seen, ["t1"], "a callback with an error is dropped, not thrown inside the addon");

  const update = adapter.applyDelta("t1", "H:3", "a:hello");
  assert.equal(update.messages[0], "from-native", "the update comes back untouched");
  assert.ok(Buffer.isBuffer(deltas[0]), "a text delta crosses as bytes");
  adapter.applyDelta("t1", "H:4", new Uint8Array([97]));
  assert.ok(Buffer.isBuffer(deltas[1]), "a byte delta crosses as bytes");
  assert.equal(deltas[1]?.toString("utf8"), "a");

  assert.equal(adapter.subscriptionCount(), 1);
  assert.equal(adapter.unsubscribe(1), true);
  assert.equal(adapter.unsubscribe(1), false, "unknown ids report false");
  assert.equal(adapter.reset(), 0);
  assert.equal(adapter.threadState("t1"), null);
  assert.equal(adapter.threadCount(), 0);
});
