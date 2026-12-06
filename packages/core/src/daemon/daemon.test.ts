import assert from "node:assert/strict";
import { test } from "node:test";
import { DaemonStore, blobHash } from "./store.ts";
import { rpcHandle, rpcParse, RPC } from "./rpc.ts";

test("blobHash is content-addressed", () => {
  assert.equal(blobHash("hello"), blobHash(Buffer.from("hello")));
  assert.notEqual(blobHash("hello"), blobHash("world"));
});

test("store: conversations, per-part message rows, media blobs", () => {
  const s = new DaemonStore(":memory:");
  s.appendMessage("c1", "user", [{ kind: "text", content: "hi" }]);
  s.appendMessage("c1", "assistant", [{ kind: "text", content: "hello" }, { kind: "media", content: "hash", mime: "image/png" }]);
  const msgs = s.messages("c1");
  assert.equal(msgs.length, 2);
  assert.equal(msgs[1]!.parts.length, 2);
  assert.equal(msgs[1]!.parts[1]!.mime, "image/png");

  const hash = s.putBlob(Buffer.from([1, 2, 3]), "application/octet-stream");
  assert.equal(s.putBlob(Buffer.from([1, 2, 3]), "application/octet-stream"), hash);
  const blob = s.getBlob(hash);
  assert.ok(blob && blob.data[0] === 1 && blob.mime === "application/octet-stream");
  assert.equal(s.getBlob("nope"), undefined);
  s.close();
});

test("rpc: handle, unknown method, parse error, notification", async () => {
  const methods = { echo: (p: unknown) => p };
  const ok = await rpcHandle({ jsonrpc: "2.0", id: 1, method: "echo", params: { a: 1 } }, methods);
  assert.deepEqual(ok, { jsonrpc: "2.0", id: 1, result: { a: 1 } });
  const no = await rpcHandle({ jsonrpc: "2.0", id: 2, method: "x" }, methods);
  assert.ok(no && "error" in no && no.error.code === RPC.NO_METHOD);
  const [, perr] = rpcParse("not json");
  assert.ok(perr && "error" in perr && perr.error.code === RPC.PARSE);
  const note = await rpcHandle({ jsonrpc: "2.0", method: "echo", params: {} }, methods);
  assert.equal(note, undefined);
});
