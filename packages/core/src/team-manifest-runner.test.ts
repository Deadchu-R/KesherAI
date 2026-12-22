import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { validateOtelTrace, type ModelTurn } from "@kesher/agent";
import { runTeamManifestFile } from "./team-manifest-runner.js";

const SAMPLE_TOML = resolve(dirname(fileURLToPath(import.meta.url)), "../../../docs/examples/sample-team.toml");

test("running the sample TOML team manifest executes subtasks over a shared workspace and exports valid step traces", async () => {
  const workspaceDir = await mkdtemp(join(tmpdir(), "kesher-team-e2e-"));
  await writeFile(join(workspaceDir, "notes.md"), "Requirement: declarative TOML teams.\n", "utf8");
  await mkdir(join(workspaceDir, ".kesher", "skills", "cite-sources"), { recursive: true });
  await writeFile(
    join(workspaceDir, ".kesher", "skills", "cite-sources", "skill.toml"),
    `
[skill]
name = "cite-sources"
description = "Always cite relative workspace paths."
role = "specialist"
instructions = "Include workspace-relative paths in file_refs."
`,
    "utf8",
  );

  let skillLoaded = false;
  const resolveModel = (role: { id: string }): ModelTurn => async (req) => {
    const sys = String(req.messages[0]!.content);
    if (role.id === "planner") {
      return {
        text: JSON.stringify({
          subtasks: [
            { task: "Analyze workspace requirements in notes.md", specialist: "analyst" },
            { task: "Draft implementation summary artifact", specialist: "builder" },
          ],
        }),
        toolCalls: [],
      };
    }
    if (role.id === "analyst") {
      skillLoaded = sys.includes("Include workspace-relative paths in file_refs.");
      return {
        text: JSON.stringify({
          findings: ["Workspace asks for declarative TOML teams"],
          file_refs: ["notes.md:1"],
          confidence: 0.92,
          open_questions: [],
        }),
        toolCalls: [],
      };
    }
    if (role.id === "builder") {
      return {
        text: JSON.stringify({
          findings: ["Wrote summary artifact to shared workspace"],
          file_refs: ["team-artifacts/summary.md"],
          confidence: 0.9,
          open_questions: [],
          artifacts: [{ path: "summary.md", content: "# Summary\nTOML team runner ready.\n" }],
        }),
        toolCalls: [],
      };
    }
    return {
      text: JSON.stringify({
        verdict: "accept",
        answer: "Executed both subtasks and saved team-artifacts/summary.md.",
        issues: [],
      }),
      toolCalls: [],
    };
  };

  const result = await runTeamManifestFile(SAMPLE_TOML, "Plan and summarize TOML teams", {
    workspaceDir,
    resolveModel,
  });

  assert.equal(result.team, "sample-research-team");
  assert.equal(skillLoaded, true);
  assert.equal(result.subtasks.length, 2);
  assert.deepEqual(result.writtenFiles, ["team-artifacts/summary.md"]);
  assert.match(await readFile(join(workspaceDir, "team-artifacts", "summary.md"), "utf8"), /TOML team runner ready/);
  assert.equal(result.answer, "Executed both subtasks and saved team-artifacts/summary.md.");
  assert.ok(result.trace);
  assert.deepEqual(validateOtelTrace(result.trace), []);
  assert.equal(result.traceExport?.fileWritten, join(workspaceDir, "traces", "team-run.otlp.json"));

  const exported = JSON.parse(
    await readFile(join(workspaceDir, "traces", "team-run.otlp.json"), "utf8"),
  ) as Parameters<typeof validateOtelTrace>[0];
  assert.deepEqual(validateOtelTrace(exported), []);
  const spanNames = exported.resourceSpans[0]!.scopeSpans[0]!.spans.map((s) => s.name);
  assert.ok(spanNames.includes("team.run"));
  assert.ok(spanNames.includes("team.planner"));
  assert.equal(spanNames.filter((n) => n === "team.specialist").length, 2);
  assert.ok(spanNames.includes("team.critic"));
});
