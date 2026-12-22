import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  discoverTomlSkills,
  loadSkillManifest,
  loadTeamManifest,
  ManifestValidationError,
  parseSkillManifest,
  parseTeamManifest,
  parseToml,
  TomlParseError,
} from "./index.js";

test("parseToml handles tables, array tables, dotted keys, multiline strings, arrays, numbers and inline tables", () => {
  const doc = `
# top comment
title = "Demo Team"
count = 1_000
ratio = 0.75
enabled = true
meta.owner = 'platform'

[nested]
literal = 'C:\\path\\stays'
multi = """
Line 1
Line 2
"""
tags = [
  "alpha",
  "beta", # trailing comment
]
inline = { a = 1, b = "two", c = false }

[[items]]
name = "first"
score = 10

[[items]]
name = "second"
score = 20
`;
  const parsed = parseToml(doc);
  assert.equal(parsed.title, "Demo Team");
  assert.equal(parsed.count, 1000);
  assert.equal(parsed.ratio, 0.75);
  assert.equal(parsed.enabled, true);
  assert.deepEqual(parsed.meta, { owner: "platform" });
  const nested = parsed.nested as Record<string, unknown>;
  assert.equal(nested.literal, "C:\\path\\stays");
  assert.equal(nested.multi, "Line 1\nLine 2\n");
  assert.deepEqual(nested.tags, ["alpha", "beta"]);
  assert.deepEqual(nested.inline, { a: 1, b: "two", c: false });
  assert.deepEqual(parsed.items, [
    { name: "first", score: 10 },
    { name: "second", score: 20 },
  ]);
});

test("parseToml rejects duplicate keys and unterminated strings with line numbers", () => {
  assert.throws(() => parseToml("a = 1\na = 2\n"), (err: unknown) => {
    return err instanceof TomlParseError && err.line === 2;
  });
  assert.throws(() => parseToml('name = "oops\n'), (err: unknown) => {
    return err instanceof TomlParseError && err.line === 1;
  });
});

test("parseSkillManifest and discoverTomlSkills load skill.toml files", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-toml-skills-"));
  await mkdir(join(root, "planner-skill"));
  await writeFile(
    join(root, "planner-skill", "skill.toml"),
    `
[skill]
name = "decompose"
description = "Break complex goals into subtasks."
version = "1.0.0"
role = "planner"
tools = ["read_file", "search"]
tags = ["planning"]
instructions = "Produce concise independent subtasks."

[meta]
author = "team"
`,
  );
  await mkdir(join(root, "broken"));
  await writeFile(join(root, "broken", "skill.toml"), 'name = "only-name"\n');

  const single = await loadSkillManifest(join(root, "planner-skill", "skill.toml"));
  assert.equal(single.name, "decompose");
  assert.equal(single.role, "planner");
  assert.deepEqual(single.tools, ["read_file", "search"]);
  assert.deepEqual(single.meta, { author: "team" });

  const discovered = await discoverTomlSkills([root, join(root, "missing")]);
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0]!.name, "decompose");
  assert.equal(discovered[0]!.meta.version, "1.0.0");

  assert.throws(() => parseSkillManifest('name = "x"\ndescription = "d"\nrole = "boss"\n'), ManifestValidationError);
});

test("parseTeamManifest and loadTeamManifest validate hub-and-spoke team manifests", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kesher-team-manifest-"));
  const file = join(dir, "team.toml");
  const manifestText = `
[team]
name = "code-review-squad"
description = "Plans, implements, and critiques workspace changes."
version = "0.1.0"
max_subtasks = 4
concurrency = 2
max_revisions = 1

[workspace]
mode = "read-write"
artifact_dir = ".team-out"

[trace]
enabled = true
service_name = "kesher-review-team"
file = "traces/run.json"

[trace.attributes]
env = "test"

[planner]
id = "lead-planner"
instructions = "Split the task into independent subtasks."
model = "planner-model"

[[specialists]]
id = "analyzer"
instructions = "Analyze files in the shared workspace."
specialties = ["analysis", "docs"]
skills = ["decompose"]
max_tokens = 500

[[specialists]]
id = "builder"
instructions = "Draft implementation notes."
specialties = ["code", "tests"]

[critic]
id = "reviewer"
instructions = "Review combined output for gaps or errors."
model = "critic-model"
`;
  await writeFile(file, manifestText);
  const team = await loadTeamManifest(file);
  assert.equal(team.name, "code-review-squad");
  assert.equal(team.maxSubtasks, 4);
  assert.equal(team.concurrency, 2);
  assert.equal(team.maxRevisions, 1);
  assert.equal(team.workspace.mode, "read-write");
  assert.equal(team.workspace.artifactDir, ".team-out");
  assert.equal(team.trace.serviceName, "kesher-review-team");
  assert.equal(team.trace.file, "traces/run.json");
  assert.deepEqual(team.trace.attributes, { env: "test" });
  assert.equal(team.planner.id, "lead-planner");
  assert.equal(team.specialists.length, 2);
  assert.equal(team.critic.id, "reviewer");

  assert.throws(
    () => parseTeamManifest('[team]\nname = "bad"\n[planner]\ninstructions = "p"\n[critic]\ninstructions = "c"\n'),
    ManifestValidationError,
  );
  assert.throws(
    () =>
      parseTeamManifest(
        '[team]\nname = "dup"\n[planner]\nid = "same"\ninstructions = "p"\n[[specialists]]\nid = "same"\ninstructions = "s"\n[critic]\ninstructions = "c"\n',
      ),
    ManifestValidationError,
  );
});
