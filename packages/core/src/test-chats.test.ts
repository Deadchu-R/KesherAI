import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanupHours, testChatTitle, testChatsToClean, TEST_CLEANUP_HOURS } from "./test-chats.js";

const now = Date.parse("2026-11-29T12:00:00Z");
const hoursAgo = (h: number) => new Date(now - h * 3600_000).toISOString();

test("the cleanup removes only unpinned test chats older than the hours", () => {
  const chats = [
    { id: "old-test", createdAt: hoursAgo(13), test: true },
    { id: "new-test", createdAt: hoursAgo(1), test: true },
    { id: "pinned-test", createdAt: hoursAgo(50), test: true, pinned: true },
    { id: "old-chat", createdAt: hoursAgo(100) },
    { id: "bad-time", createdAt: "not a time", test: true },
  ];
  assert.deepEqual(testChatsToClean(chats, 12, now), ["old-test"]);
  assert.deepEqual(testChatsToClean(chats, 0, now), ["old-test", "new-test"]);
});

test("cleanup hours: default, zero, and bad values", () => {
  assert.equal(cleanupHours(undefined), TEST_CLEANUP_HOURS);
  assert.equal(cleanupHours(0), 0);
  assert.equal(cleanupHours(2.5), 2.5);
  assert.equal(cleanupHours(-1), undefined);
  assert.equal(cleanupHours("12"), undefined);
  assert.equal(cleanupHours(Number.POSITIVE_INFINITY), undefined);
  assert.equal(cleanupHours(24 * 366), undefined);
});

test("a check's chat title has the Hebrew prefix", () => {
  assert.equal(testChatTitle("חיפוש באינטרנט"), "בדיקה: חיפוש באינטרנט");
});
