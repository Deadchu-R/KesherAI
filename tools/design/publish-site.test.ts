import { test } from "node:test";
import assert from "node:assert/strict";
import { collectGroups, renderIndexMd, scrub } from "./publish-site.js";

test("scrub stops an email, a Windows user path and token-like strings", () => {
  assert.equal(scrub('"to": "someone@gmail.com"', "a.json").length, 1);
  assert.equal(scrub('"path": "C:\\\\Users\\\\Roee\\\\Desktop"', "a.json").length, 1);
  assert.equal(scrub("C:/Users/roee/x", "a.json").length, 1);
  assert.equal(scrub("/home/someone/project", "a.json").length, 1);
  assert.equal(scrub("key sk-abcdefghijklmnopqrstuvwx", "a.json").length, 1);
  assert.equal(scrub("ghp_" + "a".repeat(36), "a.json").length, 1);
  assert.equal(scrub("Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123", "a.json").length, 1);
  assert.ok(scrub("x", "a.json").length === 0);
});

test("scrub lets placeholders through", () => {
  assert.deepEqual(scrub("user@example.com D:/Games/Platformer /home/runner/x C:\\Users\\user\\a", "a.json"), []);
  assert.deepEqual(scrub("תיקון מסך ההתחברות", "a.json"), []);
});

test("the groups list the sizes that were rendered, with absolute URLs", () => {
  const groups = collectGroups(
    [{ file: "agents.json", json: { group: "סוכנים · Agents", boards: [{ id: "A", title: "כותרת", titleEn: "Title", route: "#/a" }, { id: "B", title: "ב", route: "#/b", viewports: ["phone"] }, { id: "C", title: "ג", route: "#/c" }] } }],
    (p) => ["A.png", "APhone.png", "BPhone.png"].includes(p),
    "https://x.test/design",
  );
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0]!.boards.map((b) => [b.id, b.images.map((i) => i.viewport)]), [["A", ["desktop", "phone"]], ["B", ["phone"]]]);
  assert.equal(groups[0]!.boards[0]!.images[1]!.url, "https://x.test/design/img/APhone.png");
  const md = renderIndexMd(groups);
  assert.match(md, /כותרת \| Title \| screen #\/a \| desktop: https:\/\/x\.test\/design\/img\/A\.png/);
});
