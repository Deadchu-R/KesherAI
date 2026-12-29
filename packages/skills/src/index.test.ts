import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills, loadSkillBody, MAX_DESCRIPTION_CHARS, MAX_SKILL_BYTES, parseSkillMarkdown, skillBudgetProblem, skillsPromptSection } from "./index.js";

test("parses frontmatter with quoted and unquoted values", () => {
  const { frontmatter, body } = parseSkillMarkdown('---\nname: pdf\ndescription: "Read PDFs"\n---\n# Steps\nDo it.');
  assert.deepEqual(frontmatter, { name: "pdf", description: "Read PDFs" });
  assert.equal(body, "# Steps\nDo it.");
});

test("discovers skills, skips invalid ones and loads bodies", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-skills-"));
  await mkdir(join(root, "good"));
  await writeFile(join(root, "good", "SKILL.md"), "---\nname: good\ndescription: A good skill\n---\nBody here");
  await mkdir(join(root, "no-description"));
  await writeFile(join(root, "no-description", "SKILL.md"), "---\nname: x\n---\n");
  await mkdir(join(root, "empty"));

  const skills = await discoverSkills([root, join(root, "missing")]);
  assert.deepEqual(skills.map((s) => s.name), ["good"]);
  assert.equal(await loadSkillBody(skills[0]!), "Body here");
});

test("skill budget: an oversized SKILL.md is rejected, a long description cut", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-skills-"));
  await mkdir(join(root, "big"));
  await writeFile(join(root, "big", "SKILL.md"), `---\nname: big\ndescription: Big\n---\n${"x".repeat(MAX_SKILL_BYTES)}`);
  await mkdir(join(root, "wordy"));
  await writeFile(join(root, "wordy", "SKILL.md"), `---\nname: wordy\ndescription: ${"d".repeat(MAX_DESCRIPTION_CHARS + 50)}\n---\nBody`);
  const skills = await discoverSkills([root]);
  assert.deepEqual(skills.map((s) => s.name), ["wordy"]);
  assert.equal(skills[0]!.description.length, MAX_DESCRIPTION_CHARS);
  await assert.rejects(loadSkillBody({ name: "big", description: "Big", dir: join(root, "big"), meta: {} }), /not loaded/);
});

test("skills load lazily: discovery and the prompt never carry the instructions", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-skills-"));
  await mkdir(join(root, "lazy"));
  await writeFile(join(root, "lazy", "SKILL.md"), "---\nname: lazy\ndescription: Lazy\n---\nSECRET-BODY");
  const skills = await discoverSkills([root]);
  assert.doesNotMatch(JSON.stringify(skills) + skillsPromptSection(skills), /SECRET-BODY/);
  // Read at load time, not remembered from discovery.
  await writeFile(join(root, "lazy", "SKILL.md"), "---\nname: lazy\ndescription: Lazy\n---\nNEW-BODY");
  assert.equal(await loadSkillBody(skills[0]!), "NEW-BODY");
});

// The CI check: every SKILL.md the repository ships or uses is within the budget.
test("the repository's SKILL.md files are within the skill budget", async () => {
  const repo = join(import.meta.dirname, "../../..");
  const problems: string[] = [];
  let seen = 0;
  for (const root of ["docs/skills", "community/skills", ".claude/skills"]) {
    for (const entry of await readdir(join(repo, root), { withFileTypes: true }).catch(() => [])) {
      const text = entry.isDirectory() ? await readFile(join(repo, root, entry.name, "SKILL.md"), "utf8").catch(() => undefined) : undefined;
      if (text === undefined) continue;
      seen++;
      const problem = skillBudgetProblem(text);
      if (problem) problems.push(`${root}/${entry.name}: ${problem}`);
    }
  }
  assert.ok(seen > 0);
  assert.deepEqual(problems, []);
});

test("an empty name: means the folder's name", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-skills-"));
  await mkdir(join(root, "folder-name"));
  await writeFile(join(root, "folder-name", "SKILL.md"), '---\nname: ""\ndescription: Does it.\n---\nBody');
  assert.deepEqual((await discoverSkills([root])).map((s) => s.name), ["folder-name"]);
});
