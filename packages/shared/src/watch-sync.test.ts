import assert from "node:assert/strict";
import test from "node:test";
import { SYNC_CHATS, SYNC_MESSAGES, SYNC_MESSAGE_CHARS, buildChat, buildChatList, buildNote, decodeWatchSync, encodeWatchSync, syncPath } from "./watch-sync.js";

test("chat list is capped and drops bad ids", () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ id: `c${i}`, title: "t", at: "x", busy: false }));
  rows.push({ id: "bad id", title: "t", at: "x", busy: false });
  assert.equal(buildChatList(rows).chats.length, SYNC_CHATS);
});

test("chat keeps the last messages, cut", () => {
  const msgs = Array.from({ length: 10 }, (_, i) => ({ role: "user" as const, text: `${i}`.repeat(1000) }));
  const c = buildChat("a1", "T", true, msgs);
  assert.equal(c.messages.length, SYNC_MESSAGES);
  assert.equal(c.messages[0]!.text.length, SYNC_MESSAGE_CHARS);
  assert.throws(() => buildChat("../x", "T", false, []));
});

test("note round-trips; empty note is refused", () => {
  const n = buildNote("n1", 5, "  hello  ", "c1")!;
  assert.deepEqual(decodeWatchSync(encodeWatchSync(n)), n);
  assert.equal(buildNote("n1", 5, "   "), undefined);
});

test("decode refuses keys, junk and wrong version", () => {
  assert.equal(decodeWatchSync(JSON.stringify({ v: 1, kind: "note", id: "n", at: 1, text: "kw_abc123" })), undefined);
  assert.equal(decodeWatchSync("not json"), undefined);
  assert.equal(decodeWatchSync(JSON.stringify({ v: 2, kind: "chats", chats: [] })), undefined);
});

test("syncPath", () => assert.equal(syncPath("note"), "/kesher/sync/note"));
