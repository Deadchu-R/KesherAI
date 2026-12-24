import assert from "node:assert/strict";
import { test } from "node:test";
import { figmaHref, fileNameOf, filtered, threadsOf, type Comment } from "./figma-comments-view";

const c = (id: string, extra: Partial<Comment> = {}): Comment => ({ id, message: id, author: "a", createdAt: `2026-12-0${id}`, resolved: false, ...extra });

test("Figma comments: replies sit under their thread, newest thread first; the filter reads the thread", () => {
  const t = threadsOf([c("1", { resolved: true }), c("2"), c("3", { replyTo: "1" }), c("4", { replyTo: "99" })]);
  assert.deepEqual(t.map((x) => x.id), ["4", "2", "1"]);
  assert.deepEqual(t[2]!.replies.map((x) => x.id), ["3"]);
  assert.deepEqual(filtered(t, "open").map((x) => x.id), ["4", "2"]);
  assert.deepEqual(filtered(t, "resolved").map((x) => x.id), ["1"]);
  assert.equal(filtered(t, "all").length, 3);
});

test("Figma comments: the file name and Open in Figma come only from a figma.com link", () => {
  const link = "https://www.figma.com/design/abcDEF123456/My-App";
  assert.equal(fileNameOf(link), "My App");
  assert.equal(figmaHref(link, "4:5"), `${link}?node-id=4-5`);
  assert.equal(figmaHref("javascript:alert(1)"), "");
  assert.equal(figmaHref("https://figma.com.evil.example/design/x"), "");
});
