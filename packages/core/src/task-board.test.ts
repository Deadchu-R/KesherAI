import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TaskBoard, boardText } from "./task-board.js";

test("two agents share tasks: claim once, done with a result, notes, revisions", async () => {
  const board = new TaskBoard(join(await mkdtemp(join(tmpdir(), "board-")), "self-work", "board.json"));
  let b = await board.change("claude", [{ op: "add", title: "Refactor the composer", priority: 1 }, { op: "add", title: "Fix lint warnings" }]);
  assert.equal(b.rev, 1);
  assert.deepEqual(b.tasks.map((t) => t.id), ["t1", "t2"]);
  b = await board.change("kesher", [{ op: "claim", id: "t2" }]);
  await assert.rejects(board.change("claude", [{ op: "claim", id: "t2" }]), /already taken by kesher/);
  await assert.rejects(board.change("claude", [{ op: "note", text: "hi" }], 1), /changed/, "a stale revision changes nothing");
  b = await board.change("kesher", [{ op: "done", id: "t2", result: "commit abc123, pnpm test passed" }, { op: "note", text: "t2 done, taking nothing else", task: "t2" }], b.rev);
  assert.equal(b.tasks[1]!.status, "done");
  assert.equal(b.notes[0]!.from, "kesher");
  // Claude and self-work finish or free each other's items; an item Roee took stays his.
  b = await board.change("kesher", [{ op: "claim", id: "t1" }]);
  b = await board.change("claude", [{ op: "done", id: "t1", result: "done by Claude" }]);
  assert.equal(b.tasks[0]!.status, "done");
  assert.equal(b.tasks[0]!.updatedBy, "claude");
  b = await board.change("claude", [{ op: "add", title: "Roee's own" }]);
  await board.change("roee", [{ op: "claim", id: "t3" }]);
  await assert.rejects(board.change("claude", [{ op: "done", id: "t3", result: "x" }]), /belongs to roee/);
  await assert.rejects(board.change("kesher", [{ op: "release", id: "t3" }]), /belongs to roee/);
  const text = boardText(await board.read());
  assert.match(text, /Done: 2/);
  assert.match(text, /kesher \(t2\): t2 done/);
});

test("writes in parallel never lose a change", async () => {
  const board = new TaskBoard(join(await mkdtemp(join(tmpdir(), "board-")), "board.json"));
  await Promise.all(Array.from({ length: 20 }, (_, i) => board.change(i % 2 ? "claude" : "kesher", [{ op: "add", title: `task ${i}` }])));
  const b = await board.read();
  assert.equal(b.tasks.length, 20);
  assert.equal(b.rev, 20);
  assert.equal(new Set(b.tasks.map((t) => t.id)).size, 20);
});

test("one list with sizes: self-work takes small ones and tasks handed to it, Claude big ones; Fable stays apart", async () => {
  const board = new TaskBoard(join(await mkdtemp(join(tmpdir(), "board-")), "board.json"));
  let b = await board.change("roee", [
    { op: "add", title: "Refactor the composer" },
    { op: "add", title: "[CoolDown] Small test" },
    { op: "add", title: "Architecture review", category: "fable" },
    { op: "add", title: "Add a test", size: "small" },
  ]);
  // CoolDown joins Normal as a small task (old agents may still say "cooldown").
  assert.deepEqual(b.tasks.map((t) => [t.category, t.size]), [["normal", "big"], ["normal", "small"], ["fable", "big"], ["normal", "small"]]);
  b = await board.change("roee", [{ op: "edit", id: "t1", category: "cooldown" }]);
  assert.deepEqual([b.tasks[0]!.category, b.tasks[0]!.size], ["normal", "small"]);
  b = await board.change("roee", [{ op: "edit", id: "t1", size: "big", forKesher: true }]);
  assert.deepEqual([b.tasks[0]!.size, b.tasks[0]!.forKesher], ["big", true]);
  await assert.rejects(board.change("roee", [{ op: "edit", id: "t1", category: "other" as never }]), /normal, cooldown or fable/);
  await assert.rejects(board.change("roee", [{ op: "edit", id: "t1", size: "huge" as never }]), /small or big/);
  const text = boardText(await board.read());
  assert.match(text, /p5 \{big\} \{for self-work\} Refactor the composer/);
  assert.match(text, /p5 \{small\} \[CoolDown\] Small test/);
  assert.match(text, /p5 \{fable\} Architecture review/);
  b = await board.change("roee", [{ op: "edit", id: "t1", forKesher: false }]);
  assert.equal(b.tasks[0]!.forKesher, undefined);
});

test("the board is parsed again only when its file changed, and every read is a fresh copy", async () => {
  const board = new TaskBoard(join(await mkdtemp(join(tmpdir(), "board-")), "board.json"));
  await board.change("claude", [{ op: "add", title: "One" }]);
  const a = await board.read();
  a.tasks[0]!.title = "changed by a caller";
  assert.equal((await board.read()).tasks[0]!.title, "One", "a caller's change does not reach the cache");
  // Another writer (self-work) changes the file: the next read sees it.
  const raw = JSON.parse(await readFile(board.file, "utf8")) as { tasks: Array<{ title: string }> };
  raw.tasks[0]!.title = "Two, written by another process";
  await writeFile(board.file, JSON.stringify(raw));
  assert.equal((await board.read()).tasks[0]!.title, "Two, written by another process");
});
