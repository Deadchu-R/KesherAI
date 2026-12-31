import assert from "node:assert/strict";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import type { RunSnapshot } from "./agent-activity.js";
import { inboxIdFor, sameRun, syncIdFor, TASKS_SYNC_EVERY_MS } from "./tasks-sync.js";

test("task sync helpers match the Rust fixture", () => {
  const run: RunSnapshot = { runId: "r1", source: "inbox", title: "Fix", state: "running", step: 2, startedAt: 1, files: [] };
  const pairs: [object, object][] = [
    [run, { ...run }],
    [run, { ...run, step: 3 }],
    [run, { ...run, state: "done" }],
    [run, { ...run, label: "read_file" }],
    [run, { ...run, files: [{ path: "a.ts" }] }],
    [{}, {}],
    [{}, { files: null, waiting: null }],
    [{}, { label: null }],
    [{ step: 2 }, { step: "2" }],
    [{ label: { text: "read" } }, { label: { text: "read" } }],
    [{ files: true }, { files: [] }],
    [{ files: "😀" }, { files: [{}, {}] }],
    [{ files: { length: "1" } }, { files: [{}] }],
    [{ files: [{ path: "a.ts" }] }, { files: [{ path: "b.ts" }] }],
    [run, { ...run, runId: "r2", startedAt: 10 }],
    [{ title: "משימה", note: "בדיקה" }, { title: "משימה", note: "בדיקה" }],
    [{ title: "משימה" }, { title: "בדיקה" }],
    [{ waiting: { prompt: "המשך", choices: ["כן", "לא"] } }, { waiting: { prompt: "המשך", choices: ["כן", "לא"] } }],
    [{ waiting: { prompt: "המשך", choice: "כן" } }, { waiting: { choice: "כן", prompt: "המשך" } }],
  ];
  const changedFields = {
    of: 4, title: "Build", model: "sample", endedAt: 10, tokensIn: 1, tokensOut: 2, branch: "draft",
    link: "run-2", failReason: "failed", name: "Draft", note: "Try again", labelAt: 3,
  };
  for (const [key, value] of Object.entries(changedFields)) {
    pairs.push([run, { ...run, [key]: value }]);
  }

  const cases = [
    { op: "interval", output: TASKS_SYNC_EVERY_MS },
    ...["c-20261120-01", "ab", "", "aB0_-xYz", "a".repeat(7), "a".repeat(64), "a".repeat(65),
      "aB0_-xYz\n", "aB0_-xYé", "משימה-1234"].map((id) => ({ op: "syncIdFor", id, output: syncIdFor(id) })),
    ...["AbC_123-xyz", "", "משימה-1234"].map((id) => ({ op: "inboxIdFor", id, output: inboxIdFor(id) })),
    ...pairs.map(([a, b]) => ({ op: "sameRun", a, b, output: sameRun(a as RunSnapshot, b as RunSnapshot) })),
  ];

  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("tasks_sync", cases);
  assert.deepEqual(readGolden("tasks_sync").map((c) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
});
