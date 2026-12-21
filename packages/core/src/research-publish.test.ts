import { test } from "node:test";
import assert from "node:assert/strict";
import { indexWithLine, publishResearch, researchPathAllowed, synthesisWithReport } from "./research-publish.js";

const INDEX = "# Research index\n\nIntro.\n\n| Id | Topic | File |\n|---|---|---|\n| c-1 | Old | [c-1.md](c-1.md) |\n";
const SYNTHESIS_PATH = "docs/research/SYNTHESIS-2026-11-22.md";
const SYNTHESIS = "## Coverage table: every report file\n\n| Report | Tasks |\n|---|---|\n| `c-1.md` (curated) | X-1 |\n\nAfter the table.\n";
const REPORT = "# Nine\n\n## Tasks\n### T1: First task\n### T2: Second task\n\n## Notes\n### T3: Outside the task list\n";

test("indexWithLine: new id first under the header, a known id replaced", () => {
  const a = indexWithLine(INDEX, "c-2", "New | topic");
  assert.match(a, /\|---\|---\|---\|\n\| c-2 \| New topic \| \[c-2\.md\]\(c-2\.md\) \|\n\| c-1 \|/);
  const b = indexWithLine(INDEX, "c-1", "Better");
  assert.equal(b.split("\n").filter((l) => l.startsWith("| c-1 |")).length, 1);
  assert.match(b, /\| c-1 \| Better \|/);
});

test("researchPathAllowed: only docs/research markdown", () => {
  assert.ok(researchPathAllowed("docs/research/c-20261122-01.md"));
  assert.ok(researchPathAllowed("docs/research/INDEX.md"));
  assert.ok(!researchPathAllowed("docs/WORK_LIST.md"));
  assert.ok(!researchPathAllowed("docs/research/../x.md"));
  assert.ok(!researchPathAllowed("packages/core/src/a.ts"));
});

/** A fake git: records calls; diff and push answers come from the test. */
function fakeGit(diff: string, pushes: Array<{ code: number; out: string }>) {
  const calls: string[] = [];
  const git = async (_cwd: string, args: string[]) => {
    calls.push(args.join(" "));
    if (args[0] === "diff") return { code: 0, out: diff };
    if (args[0] === "push") return pushes.shift() ?? { code: 0, out: "" };
    if (args[0] === "rev-parse") return { code: 0, out: "abc123\n" };
    return { code: 0, out: "" };
  };
  return { git, calls };
}

test("synthesisWithReport: preserves curated rows and updates generated rows in place", () => {
  const original = SYNTHESIS.replace(/\n/g, "\r\n");
  assert.equal(synthesisWithReport(original, "c-1.md", REPORT), original);
  const added = synthesisWithReport(original, "c-9.md", REPORT);
  const row = "| [`c-9.md`](c-9.md) | `T1`, `T2` |\r\n";
  assert.equal(added, original.replace("\r\n\r\nAfter", `\r\n${row}\r\nAfter`));
  assert.equal(synthesisWithReport(added, "c-9.md", REPORT), added);
  const updated = synthesisWithReport(added, "c-9.md", "# Nine");
  assert.equal(updated, added.replace(row, "| [`c-9.md`](c-9.md) | — |\r\n"));
});

test("publishResearch: stages report, index and coverage together, retrying a rejected push", async () => {
  const files: Record<string, string> = { "docs/research/INDEX.md": INDEX, [SYNTHESIS_PATH]: SYNTHESIS };
  const { git, calls } = fakeGit(`docs/research/c-9.md\ndocs/research/INDEX.md\n${SYNTHESIS_PATH}\n`, [{ code: 1, out: "! [rejected] (fetch first)" }, { code: 0, out: "" }]);
  const sha = await publishResearch(git, "/wt", { id: "c-9", title: "Nine", text: REPORT.trimEnd() }, [], async (p, t) => { files[p] = t; }, async (p) => files[p] ?? "");
  assert.equal(sha, "abc123");
  assert.equal(files["docs/research/c-9.md"], REPORT);
  assert.match(files["docs/research/INDEX.md"]!, /\| c-9 \| Nine \|/);
  assert.equal(files[SYNTHESIS_PATH], synthesisWithReport(SYNTHESIS, "c-9.md", REPORT));
  assert.equal(calls.filter((c) => c === `add -- docs/research/c-9.md docs/research/INDEX.md ${SYNTHESIS_PATH}`).length, 2);
  assert.equal(calls.filter((c) => c.startsWith("push")).length, 2);
  assert.ok(calls.every((c) => !c.includes("--force")));
});

test("publishResearch: refuses a commit that touches another path", async () => {
  const { git, calls } = fakeGit("docs/research/c-9.md\npackages/core/src/a.ts\n", []);
  await assert.rejects(publishResearch(git, "/wt", { id: "c-9", title: "Nine", text: "x" }, [], async () => {}, async () => SYNTHESIS), /only docs\/research/);
  assert.ok(!calls.some((c) => c.startsWith("push")));
});
