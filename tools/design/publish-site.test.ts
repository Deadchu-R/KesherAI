import { test } from "node:test";
import assert from "node:assert/strict";
import { blameLines, boardDates, boardsJson, collectGroups, newestOverall, pdfKeyOf, pngSize, renderIndexMd, scrub, type SiteGroup } from "./publish-site.js";

test("scrub stops an email, a Windows user path and token-like strings", () => {
  assert.equal(scrub('"to": "someone@gmail.com"', "a.json").length, 1);
  assert.equal(scrub('"path": "C:\\\\Users\\\\Dana\\\\Desktop"', "a.json").length, 1);
  assert.equal(scrub("C:/Users/dana/x", "a.json").length, 1);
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

test("files with the same group become one category; the newest board is marked; a redesign pairs with its old board", () => {
  const dates: Record<string, string> = { A: "2026-12-01T10:00:00.000Z", B: "2026-12-05T10:00:00.000Z", C: "2026-12-05T10:00:00.000Z", Old: "2026-12-06T10:00:00.000Z", New: "2026-12-04T10:00:00.000Z" };
  const groups = collectGroups(
    [
      { file: "a.json", json: { group: "סוכנים · Agents", boards: [{ id: "A", title: "א", route: "#/a" }, { id: "B", title: "ב", route: "#/b" }] } },
      { file: "b.json", json: { group: "סוכנים · Agents", boards: [{ id: "C", title: "ג", route: "#/c" }] } },
      { file: "c.json", json: { group: "צ'אט · Chat", boards: [{ id: "Old", title: "ישן", route: "#/o" }, { id: "New", title: "חדש", route: "#/o", replaces: "Old" }, { id: "Lost", title: "x", route: "#/x", replaces: "Missing" }] } },
    ],
    () => true,
    "https://x.test/design/",
    (_f, id) => dates[id],
  );
  assert.deepEqual(groups.map((g) => [g.slug, g.boards.length]), [["a", 3], ["c", 3]]);
  // B and C share the latest date: the one added last (C) wins.
  assert.deepEqual(groups[0]!.boards.filter((b) => b.newest).map((b) => b.id), ["C"]);
  const chat = new Map(groups[1]!.boards.map((b) => [b.id, b]));
  assert.equal(chat.get("Old")!.replacedBy, "New");
  assert.equal(chat.get("New")!.replaces, "Old");
  assert.equal(chat.get("Lost")!.replaces, undefined);
  // An old board is never "newest", even with a later date.
  assert.equal(chat.get("Old")!.newest, undefined);
  assert.equal(newestOverall(groups)!.board.id, "C");
  assert.match(renderIndexMd(groups), /redesign of Old/);
});

test("board dates come from the newest blame time inside each board's lines", () => {
  const porcelain = [
    ["{", 100], [' "group": "x",', 100], [' "boards": [', 100], ["  {", 100], ['   "id": "A",', 200], ['   "title": "a"', 900],
    ["  },", 100], ["  {", 100], ['   "id": "B",', 300], ["  }", 100], [" ]", 100], ["}", 100],
  ].map(([text, t]) => `abc 1 1 1\ncommitter-time ${t}\n\t${text}`).join("\n");
  const d = boardDates(blameLines(porcelain), ["A", "B", "Z"]);
  assert.equal(d.get("A"), new Date(900_000).toISOString());
  assert.equal(d.get("B"), new Date(300_000).toISOString());
  assert.equal(d.has("Z"), false);
});

test("pngSize reads the header", () => {
  const head = Buffer.alloc(24);
  head.writeUInt32BE(0x89504e47, 0);
  head.write("IHDR", 12, "latin1");
  head.writeUInt32BE(1280, 16);
  head.writeUInt32BE(900, 20);
  assert.deepEqual(pngSize(head), { width: 1280, height: 900 });
  assert.equal(pngSize(Buffer.from("not a png at all, really")), undefined);
});

test("boards.json carries the commit, PC pictures, stale and failed boards; the PDF key follows the pictures", () => {
  const g: SiteGroup = { group: "g", slug: "g", boards: [{ id: "A", title: "a", titleEn: "A", route: "#/", images: [{ viewport: "desktop", file: "img/A.png", url: "u", sha256: "1" }] }] };
  const json = JSON.parse(boardsJson("https://x.test/d", [g], { commit: "c0ffee", pc: "beef", stale: ["A"] }, ["Z"])) as Record<string, unknown>;
  assert.deepEqual([json.commit, json.pc, json.stale, json.failed], ["c0ffee", "beef", ["A"], ["Z"]]);
  const key = pdfKeyOf(g);
  assert.equal(pdfKeyOf(structuredClone(g)), key);
  g.boards[0]!.images[0]!.sha256 = "2";
  assert.notEqual(pdfKeyOf(g), key);
});
