import assert from "node:assert/strict";
import { test } from "node:test";
import { isMegaChat, megaFromHere, megaPending, megaSegments, megaTail, megaText, newMegaSegments, nextMegaMemo, segmentText, type MegaSegment , designBoards, boardSlug, MAX_BOARD_BYTES } from "./gemini-mega.js";
import { chatKind, READER_DEFAULTS, scheduleConfirmation } from "./gemini-reader.js";

const kindOf = (l: string) => chatKind(l, READER_DEFAULTS);
const seg = (text: string, o: { writing?: boolean } = {}) => megaSegments({ text }, kindOf, scheduleConfirmation, o);
const report = (topic: string) => `## ${topic} report\nWhat each competitor does with ${topic}, the plan in steps and the tasks.\nS — Build ${topic} — How to check it is done: it works.`;

/** A standing chat with three prompts (one a "Schedule this task" one) and a personal message between them. */
const THREE = [
  "You said", "KesherAI#1 Voice mode", "Research topic: voice", "Gemini said", report("voice"),
  "You said", "what's the weather tomorrow?", "Gemini said", "Sunny.",
  "You said", "Schedule this task: run it once at 21:00 (Israel time). Title the chat exactly as the next line.", "KesherAI#2 Sync engine", "Gemini said", "Show thinking", report("sync"),
  "Today",
  "You said", "KesherAI research: Image editor layers", "Gemini said", report("layers"),
].join("\n");

test("mega chat: a chat is standing by its id in the settings or by its 'KesherAI hub' title", () => {
  assert.ok(isMegaChat({ id: "abc", title: "anything" }, ["abc", "def"]));
  assert.ok(isMegaChat({ id: "zzz", title: "\u200fKesherAI hub — research" }, []));
  assert.ok(!isMegaChat({ id: "zzz", title: "KesherAI#4 hub design" }, ["abc"]));
});

test("mega chat: each KesherAI prompt and its answers is one segment; other messages are left out", () => {
  const s = seg(THREE);
  assert.deepEqual(s.map((x) => [x.index, x.kind, x.id, x.title]), [[0, "research", 1, "KesherAI#1 Voice mode"], [1, "research", 2, "KesherAI#2 Sync engine"], [2, "research", undefined, "KesherAI research: Image editor layers"]]);
  assert.match(s[1]!.report, /sync report/);
  assert.equal(s[1]!.answers.length, 1, "'Show thinking' right after 'Gemini said' is the same answer");
  assert.equal(s[1]!.date, "Today");
  assert.match(segmentText(s[0]!), /^You said\nKesherAI#1 Voice mode[\s\S]*Gemini said\n## voice report/);
  assert.equal(new Set(s.map((x) => x.hash)).size, 3);
  // The last answer still being written waits for the next run.
  assert.equal(seg(THREE, { writing: true }).length, 2);
});

test("mega chat: only segments after the last one read are new; old ones are never read again", () => {
  const first = seg(THREE);
  assert.equal(newMegaSegments(first, undefined).length, 3);
  const memo = nextMegaMemo(undefined, first, first, [], 1);
  assert.equal(memo.lastHash, first[2]!.hash);
  assert.equal(newMegaSegments(first, memo).length, 0, "nothing new");
  const more = seg(`${THREE}\nYou said\nKesherAI#4 Model hub\nGemini said\n${report("hub")}`);
  const fresh = newMegaSegments(more, memo);
  assert.deepEqual(fresh.map((x) => x.title), ["KesherAI#4 Model hub"]);
  // Even when the page shows only the tail (the indexes shift), the cursor is found by its hash.
  const tail = megaTail(more, 2);
  assert.deepEqual(tail.map((x) => x.title), ["KesherAI research: Image editor layers", "KesherAI#4 Model hub"]);
  assert.deepEqual(newMegaSegments(tail, memo).map((x) => x.title), ["KesherAI#4 Model hub"]);
  // A handled segment is never returned again, whatever the cursor says.
  assert.equal(newMegaSegments(more, { ...memo, lastHash: "gone" }).length, 1);
});

test("mega chat: a prompt with only a scheduling confirmation waits, and is read once its report arrives", () => {
  const confirm = "Okay, I've scheduled this task to run once at 21:00.";
  const before = seg(["You said", "KesherAI#7 Agents", "Gemini said", confirm, "You said", "KesherAI#8 Video", "Gemini said", report("video")].join("\n"));
  assert.deepEqual(newMegaSegments(before, undefined).map((x) => x.id), [8]);
  const handled = newMegaSegments(before, undefined);
  const pending = megaPending(before, [], new Set(handled.map((h) => h.promptKey)), 5, () => 99);
  assert.deepEqual(pending.map((p) => [p.title, p.id, p.dueAt]), [["KesherAI#7 Agents", 7, 99]]);
  const memo = nextMegaMemo(undefined, before, handled, pending, 5);
  // The report now comes under the waiting prompt (before the cursor): it is new.
  const after = seg(["You said", "KesherAI#7 Agents", "Gemini said", confirm, "Gemini said", report("agents"), "You said", "KesherAI#8 Video", "Gemini said", report("video")].join("\n"));
  const fresh = newMegaSegments(after, memo);
  assert.deepEqual(fresh.map((x) => x.id), [7]);
  assert.deepEqual(megaPending(after, memo.pending, new Set(fresh.map((f) => f.promptKey)), 6), []);
});

test("mega chat: tail reading keeps the page's end and the last K prompts; 'read from here' marks all read", () => {
  const long = `${"older text\n".repeat(50)}${THREE}`;
  const cut = megaText(long, THREE.length + 5);
  assert.ok(cut.length <= THREE.length + 5);
  assert.ok(cut.endsWith(report("layers")));
  assert.equal(seg(cut).length, 3);
  // A cut that splits the first message leaves it out (no "You said" label before it).
  assert.equal(seg(megaText(THREE, THREE.length - 3)).length, 2);
  const many: MegaSegment[] = seg(Array.from({ length: 15 }, (_, i) => `You said\nKesherAI#${i + 1} Topic ${i}\nGemini said\n${report(`t${i}`)}`).join("\n"));
  assert.equal(many.length, 15);
  assert.deepEqual(megaTail(many).map((x) => x.id), [6, 7, 8, 9, 10, 11, 12, 13, 14, 15], "the default tail is the last 10");
  const here = megaFromHere(many, 1);
  assert.equal(newMegaSegments(many, here).length, 0);
});

test("design hand-over: the marker line makes a design segment; html blocks: a duplicate name, a cut-off block, a too-big one", () => {
  const html = (name: string, end = true) => `<!-- ${name} -->\n<html><body>x</body>${end ? "\n</html>" : ""}`;
  const answer = ["Here are the boards.", "```html", html("Home Screen.html"), "```", "```html", html("home-screen.html"), "```", "```html", html("settings.html", false), "```", "```html", `<!-- big.html -->\n${"a".repeat(MAX_BOARD_BYTES + 1)}`, "```", "```js", "ignored()", "```"].join("\n");
  const page = ["You said", "KesherAI design: Settings and home", "Gemini said", answer].join("\n");
  const segs = megaSegments({ text: page }, () => undefined, () => false);
  assert.equal(segs.length, 1);
  assert.equal(segs[0]!.kind, "design");
  assert.equal(segs[0]!.title, "Settings and home");
  const boards = designBoards(segs[0]!.report);
  assert.deepEqual(boards.map((b) => [b.slug, b.partial, b.tooBig]), [["home-screen", false, false], ["home-screen", false, false], ["settings", true, false], ["big", true, true]]);
  assert.equal(boardSlug("<!-- file: ../Evil Name!!.html -->\n<html>", "x"), "evil-name");
  assert.equal(boardSlug("<div>", "board-1"), "board-1");
  assert.equal(boardSlug(`<!-- ${"a".repeat(90)}.html -->`, "x").length, 60);
  // A block still open at the end (no closing fence) is partial.
  assert.deepEqual(designBoards("```html\n<!-- a.html -->\n<html>").map((b) => b.partial), [true]);
});
