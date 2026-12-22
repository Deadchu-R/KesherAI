import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { validateOtelTrace } from "./otel-trace.js";
import type { ModelTurn } from "./session.js";
import {
  createSharedWorkspace,
  parsePlannedSubtasks,
  runTeamManifest,
  type TeamRunnerManifest,
} from "./team-runner.js";

const sampleManifest: TeamRunnerManifest = {
  name: "sample-hub-spoke",
  description: "Planner, specialists, and critic collaborating over a shared workspace.",
  version: "1.0.0",
  maxSubtasks: 3,
  concurrency: 2,
  maxRevisions: 1,
  workspace: { mode: "read-write", artifactDir: "artifacts" },
  trace: {
    enabled: true,
    serviceName: "kesher-team-sample",
    file: "traces/sample-run.json",
    attributes: { mode: "test" },
  },
  planner: {
    id: "planner",
    kind: "planner",
    instructions: "Decompose requests into independent subtasks.",
    model: "planner-mock",
    skills: [],
    specialties: ["planning"],
  },
  specialists: [
    {
      id: "researcher",
      kind: "specialist",
      instructions: "Inspect workspace inputs and record findings.",
      model: "specialist-a",
      skills: ["audit"],
      specialties: ["analysis", "docs"],
    },
    {
      id: "implementer",
      kind: "specialist",
      instructions: "Write structured implementation notes to the shared workspace.",
      model: "specialist-b",
      skills: [],
      specialties: ["code", "design"],
    },
  ],
  critic: {
    id: "critic",
    kind: "critic",
    instructions: "Verify completeness and integrate the final response.",
    model: "critic-mock",
    skills: [],
    specialties: ["review"],
  },
};

test("createSharedWorkspace guards against traversal and enforces read-only mode", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-ws-"));
  await writeFile(join(dir, "input.txt"), "hello world", "utf8");
  const ro = createSharedWorkspace(dir, "read-only");
  assert.deepEqual(await ro.listFiles(), ["input.txt"]);
  assert.equal(await ro.readFile("input.txt"), "hello world");
  await assert.rejects(ro.writeArtifact("out.txt", "nope"), /read-only/);

  const rw = createSharedWorkspace(dir, "read-write", "artifacts");
  const written = await rw.writeArtifact("notes.md", "ok");
  assert.equal(written, "artifacts/notes.md");
  await assert.rejects(rw.writeArtifact("../escape.md", "bad"), /Unsafe/);
});

test("parsePlannedSubtasks routes structured JSON subtasks to matching specialists", () => {
  const subtasks = parsePlannedSubtasks(
    JSON.stringify({
      subtasks: [
        { task: "Audit architecture docs", specialist: "researcher" },
        { task: "Draft code outline", specialist: "implementer" },
        { task: "Check design edge cases" },
      ],
    }),
    sampleManifest.specialists,
    3,
  );
  assert.deepEqual(
    subtasks.map((s) => s.specialistId),
    ["researcher", "implementer", "implementer"],
  );
});

test("runTeamManifest executes planner -> specialists -> critic revision -> trace export over shared workspace", async () => {
  const workspaceDir = await mkdtemp(join(tmpdir(), "kesher-team-run-"));
  await writeFile(join(workspaceDir, "README.md"), "# Sample project\nGoal: add tracing.\n", "utf8");

  let clock = 1_700_000_000_000;
  let criticCalls = 0;
  let seenSkill = false;
  const exportedTraces: number[] = [];

  const turnFor = (roleId: string): ModelTurn => {
    return async (req) => {
      const system = String(req.messages[0]!.content);
      const user = String(req.messages[1]!.content);
      if (roleId === "planner") {
        return {
          text: JSON.stringify({
            subtasks: [
              { task: "Analyze README requirements", specialist: "researcher" },
              { task: "Write design artifact", specialist: "implementer" },
            ],
          }),
          toolCalls: [],
        };
      }
      if (roleId === "researcher") {
        if (system.includes("Skill (audit):")) seenSkill = true;
        return {
          text: JSON.stringify({
            findings: ["README requests tracing support"],
            file_refs: ["README.md:1"],
            confidence: 0.9,
            open_questions: [],
          }),
          toolCalls: [],
        };
      }
      if (roleId === "implementer") {
        const revised = user.includes("Critic feedback");
        return {
          text: JSON.stringify({
            findings: [revised ? "Added error-handling section" : "Drafted initial tracing plan"],
            file_refs: ["artifacts/design.md"],
            confidence: revised ? 0.95 : 0.7,
            open_questions: [],
            artifacts: [
              { path: "design.md", content: revised ? "# Design\nIncludes error handling.\n" : "# Design\nDraft.\n" },
              { path: "../blocked.md", content: "must be rejected" },
            ],
          }),
          toolCalls: [],
        };
      }
      // Critic requests one revision, then accepts.
      criticCalls++;
      if (criticCalls === 1) {
        return {
          text: JSON.stringify({
            verdict: "revise",
            answer: "Draft incomplete",
            issues: ["Include error handling in artifacts/design.md"],
            target_subtask: 1,
          }),
          toolCalls: [],
        };
      }
      return {
        text: JSON.stringify({
          verdict: "accept",
          answer: "Tracing plan complete with error handling in artifacts/design.md.",
          issues: [],
        }),
        toolCalls: [],
      };
    };
  };

  const result = await runTeamManifest("Add step tracing", sampleManifest, {
    workspaceDir,
    resolveModel: (role) => turnFor(role.id),
    skillInstructions: { audit: "Cite relative file paths and line numbers." },
    traceExporter: (payload) => {
      exportedTraces.push(payload.resourceSpans[0]!.scopeSpans[0]!.spans.length);
    },
    nowMs: () => (clock += 10),
  });

  assert.equal(seenSkill, true);
  assert.equal(result.revisions, 1);
  assert.equal(result.subtasks.length, 2);
  assert.equal(result.answer, "Tracing plan complete with error handling in artifacts/design.md.");
  assert.deepEqual(result.writtenFiles, ["artifacts/design.md"]);
  assert.match(await readFile(join(workspaceDir, "artifacts", "design.md"), "utf8"), /error handling/);

  // Trace checks: valid OTLP structure, parent-child links, file saved, callback invoked.
  assert.ok(result.trace);
  assert.deepEqual(validateOtelTrace(result.trace), []);
  const spans = result.trace.resourceSpans[0]!.scopeSpans[0]!.spans;
  assert.equal(spans.some((s) => s.name === "team.planner"), true);
  assert.equal(spans.filter((s) => s.name === "team.specialist").length, 3);
  assert.equal(spans.filter((s) => s.name === "team.critic").length, 2);
  assert.equal(spans.filter((s) => s.name === "team.run").length, 1);
  assert.deepEqual(exportedTraces, [spans.length]);
  assert.equal(result.traceExport?.exported, true);
  assert.equal(result.traceExport?.errors.length, 0);

  const savedTrace = JSON.parse(await readFile(join(workspaceDir, "traces", "sample-run.json"), "utf8")) as Parameters<
    typeof validateOtelTrace
  >[0];
  assert.deepEqual(validateOtelTrace(savedTrace), []);
});
