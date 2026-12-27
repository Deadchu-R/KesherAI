import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { leadResumePrompt, type HasFile } from "@kesher/shared";
import { projectFiles } from "./project-files.js";
import { agentPrompt } from "./task-inbox.js";
import { selfWorkBrief } from "./self-work.js";
import { nightWakePrompt } from "./night-lead-watchdog.js";
import { standingLoopNote } from "./work-loop.js";
import { defaultSelfWorkGoal } from "./server/build-extras.js";
import { splitGoal } from "./work-feeder.js";

/** KesherAI's documents that an instruction may name. */
const DOCS = ["AGENTS.md", "CLAUDE.md", "docs/REPO_MAP.md", "docs/WORK_LIST.md", "docs/HANDOFF.md", "docs/RESEARCH_LOG.md", "docs/research/INDEX.md", "docs/research/BACKLOG.md"];
const NAMED = /AGENTS\.md|CLAUDE\.md|REPO_MAP|WORK_LIST|HANDOFF|handoff\.md|RESEARCH_LOG|INDEX\.md|BACKLOG\.md|KESHERD|READY_TASKS/;

function project(files: string[]): { dir: string; has: HasFile } {
  const dir = mkdtempSync(join(tmpdir(), "a11-"));
  for (const f of files) {
    mkdirSync(dirname(join(dir, f)), { recursive: true });
    writeFileSync(join(dir, f), "x");
  }
  return { dir, has: projectFiles(dir) };
}

const spec = { title: "t", goal: "g", kind: "code", id: "c-1", allowedPaths: ["src/**"], forbiddenPaths: [] } as never;
const research = { title: "t", goal: "g", kind: "research", id: "r-1", allowedPaths: [], forbiddenPaths: [] } as never;
const self = { goal: "g", branch: "self/x", check: "" };
const note = { at: 0, lastSeen: 0, reason: "restart" };

/** Every instruction builder, for one project. */
function all(has: HasFile, shared: string): string[] {
  return [agentPrompt(spec, "b", "", has), agentPrompt(research, "b", "", has), selfWorkBrief(self, 1, shared, undefined, has), defaultSelfWorkGoal(has), standingLoopNote(has), nightWakePrompt(0, has), leadResumePrompt(note, has)];
}

test("a project without documents is sent to read none of them", () => {
  const p = project(["src/a.py"]);
  try {
    for (const text of all(p.has, p.dir)) assert.doesNotMatch(text, NAMED);
    assert.match(agentPrompt(spec, "b", "", p.has), /a git worktree\. Read no file "for context": the task below gives the item and the files\.\n/);
    assert.match(agentPrompt(spec, "b", "", p.has), /never read the same part twice\), write a plan/);
  } finally {
    rmSync(p.dir, { recursive: true, force: true });
  }
  assert.equal(projectFiles(undefined)("AGENTS.md"), false);
});

test("a project with KesherAI's documents gets the instructions as before", () => {
  const p = project([...DOCS, "handoff.md"]);
  try {
    assert.deepEqual(all(p.has, p.dir), all(() => true, p.dir));
    assert.match(agentPrompt(spec, "b", "", p.has), /Read AGENTS\.md first and follow it \(read no other file "for context": the task below gives the item and the files\)\./);
    assert.match(agentPrompt(spec, "b", "", p.has), /; docs\/WORK_LIST\.md, HANDOFF\.md and RESEARCH_LOG\.md are searched for their section, never read whole\)/);
  } finally {
    rmSync(p.dir, { recursive: true, force: true });
  }
});

test("only the documents the project has are named", () => {
  const p = project(["CLAUDE.md", "docs/WORK_LIST.md"]);
  try {
    const text = agentPrompt(spec, "b", "", p.has);
    assert.match(text, /Read CLAUDE\.md first/);
    assert.match(text, /; docs\/WORK_LIST\.md is searched for its section/);
    assert.doesNotMatch(text, /AGENTS|REPO_MAP|HANDOFF|RESEARCH_LOG/);
    assert.match(nightWakePrompt(0, p.has), /Read CLAUDE\.md, then read the lead channel \(kesher_lead_inbox\) and search docs\/WORK_LIST\.md for the night plan/);
  } finally {
    rmSync(p.dir, { recursive: true, force: true });
  }
});

test("the split task names only the lists that were read", () => {
  const bare = splitGoal(["1.9: a thing"], 0, false, false);
  assert.doesNotMatch(bare, /KESHERD|head says|head of that file/);
  assert.match(bare, /create it with a `## Tasks` heading/);
  const full = splitGoal(["1.9: a thing"], 3, true, true);
  assert.match(full, /READY_TASKS\.md \(its head says the format; ids go on from RT-4\)/);
  assert.match(full, /docs\/WORK_LIST\.md, and for a K row in docs\/KESHERD\.md\):/);
  assert.match(full, /A part that the head of that file gives to Claude says Who CLAUDE\./);
});
