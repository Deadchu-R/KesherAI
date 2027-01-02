/** The live progress notes of the engine in kesherd. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { InboxTaskView } from "@kesher/shared";
import type { ProgressNote } from "./inbox-progress.js";
import { ProgressNotes } from "./kesherd-progress.js";

const task = (o: Partial<InboxTaskView>) => ({ id: "t-1", title: "T", status: "running", runBy: "codex", kind: "code", startedAt: Date.now(), maxMinutes: 30, steps: 1, goal: "g", acceptance: "", maxFiles: 5, ...o }) as InboxTaskView;

test("a running task has a note until its run ends", () => {
  const sent: ProgressNote[] = [];
  const ended: string[] = [];
  const notes = new ProgressNotes((n) => sent.push(n), (ref) => ended.push(ref));
  notes.seen(task({}));
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.taskId, "t-1");
  notes.seen(task({ status: "pushed" as InboxTaskView["status"], endedAt: Date.now() }));
  assert.deepEqual(ended, ["agy-t-1"]);
  notes.seen(task({ id: "t-2", runBy: "gemini-code" }));
  assert.equal(sent.length, 1);
  notes.stop();
});
