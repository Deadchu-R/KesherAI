import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discoverSkills, loadSkillBody, parseSkillMarkdown, skillsPromptSection } from "./index.js";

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

test("parses frontmatter tolerantly: BOM, blank lines, CRLF, upper-case keys, block scalars", () => {
  const folded = parseSkillMarkdown(String.fromCharCode(0xfeff) + "\n---\r\nName: deploy\r\ndescription: >\r\n  Ship the app\r\n  safely.\r\nbroken line\r\n---\r\nSteps");
  assert.deepEqual(folded.frontmatter, { name: "deploy", description: "Ship the app safely." });
  assert.equal(folded.body, "Steps");
  const literal = parseSkillMarkdown("---\ndescription: |\n  one\n  two\n---");
  assert.equal(literal.frontmatter.description, "one\ntwo");
  assert.deepEqual(parseSkillMarkdown("no frontmatter").frontmatter, {});
});

test("discovers nested skills within depth and folder limits, skipping heavy folders", async () => {
  const root = await mkdtemp(join(tmpdir(), "kesher-skills-nested-"));
  const skill = async (rel: string, name: string): Promise<void> => {
    await mkdir(join(root, rel), { recursive: true });
    await writeFile(join(root, rel, "SKILL.md"), `---\nname: ${name}\ndescription: ${name} skill\n---\nBody`);
  };
  await skill("top", "top");
  await skill("group/inner", "inner");
  await skill("top/resources/hidden", "hidden"); // inside a skill folder: not searched
  await skill("a/b/c/deep", "deep"); // depth 4: beyond the default 3
  await skill("node_modules/pkg", "pkg");
  assert.deepEqual((await discoverSkills([root])).map((s) => s.name), ["inner", "top"]);
  assert.deepEqual((await discoverSkills([root], { maxDepth: 1 })).map((s) => s.name), ["top"]);
  assert.deepEqual((await discoverSkills([root], { maxDepth: 4 })).map((s) => s.name), ["deep", "inner", "top"]);
  assert.deepEqual((await discoverSkills([root], { maxDirs: 1 })).map((s) => s.name), ["top"]);
});

test("the catalog is compact: capped lines and shortened one-line descriptions", () => {
  const mk = (name: string, description: string) => ({ name, description, dir: "", meta: {} });
  const text = skillsPromptSection([mk("a", "word ".repeat(100)), mk("b", "two\nlines"), mk("c", "extra")], { maxSkills: 2, maxDescription: 40 });
  const lines = text.split("\n");
  assert.equal(lines.length, 4);
  assert.ok(lines[1]!.length <= "- a: ".length + 40 && lines[1]!.endsWith("…"));
  assert.equal(lines[2], "- b: two lines");
  assert.equal(lines[3], "- (1 more skills not listed)");
  assert.equal(skillsPromptSection([]), "");
});
