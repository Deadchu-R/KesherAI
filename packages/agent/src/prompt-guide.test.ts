import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GUIDE_BUDGET_BYTES, readProjectGuide, readProjectGuideChecked, readProjectGuides } from "./prompt.js";

test("AGENTS.md loses hidden characters before the prompt, with a warning; Hebrew stays (r-20261205-279)", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-guide-"));
  const zw = String.fromCodePoint(0x200b);
  await writeFile(join(ws, "AGENTS.md"), `${String.fromCodePoint(0xfeff)}# כללים\nכתוב${zw} בעברית.${String.fromCodePoint(0xe0049, 0xe0067)}\n`);
  const checked = await readProjectGuideChecked(ws);
  assert.equal(checked?.text, "# כללים\nכתוב בעברית.\n");
  assert.equal(checked?.file, "AGENTS.md");
  assert.match(checked?.warning ?? "", /Removed 3 hidden characters from AGENTS\.md \(1 zero-width, 2 tag\)/);
  const guide = await readProjectGuide(ws);
  assert.match(guide ?? "", /^\[KesherAI security note: Removed 3 hidden characters/);
  assert.ok(guide?.endsWith("# כללים\nכתוב בעברית.\n"));
});

test("a clean CLAUDE.md is read as it is, with no note", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-guide-clean-"));
  await writeFile(join(ws, "CLAUDE.md"), "# Rules\nשלום.\n");
  assert.equal(await readProjectGuide(ws), "# Rules\nשלום.\n");
  assert.equal((await readProjectGuideChecked(ws))?.warning, "");
});

test("AGENTS.md and CLAUDE.md are both read, with per-folder CLAUDE.md files (r-20261205-283)", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-guide-both-"));
  await writeFile(join(ws, "AGENTS.md"), "agents rules\n");
  await writeFile(join(ws, "CLAUDE.md"), "claude rules\n");
  await mkdir(join(ws, "web", "src"), { recursive: true });
  await mkdir(join(ws, "node_modules", "x"), { recursive: true });
  await writeFile(join(ws, "web", "src", "CLAUDE.md"), "web rules\n");
  await writeFile(join(ws, "node_modules", "x", "CLAUDE.md"), "never\n");
  const g = await readProjectGuides(ws);
  assert.deepEqual(g.files.map((f) => [f.file, f.scope, f.truncated]), [["AGENTS.md", "", false], ["CLAUDE.md", "", false], ["web/src/CLAUDE.md", "web/src", false]]);
  assert.match(g.text, /--- AGENTS\.md ---\nagents rules/);
  assert.match(g.text, /--- CLAUDE\.md ---\nclaude rules/);
  assert.match(g.text, /--- web\/src\/CLAUDE\.md \(applies to files under web\/src\/\) ---\nweb rules/);
  assert.deepEqual(g.warnings, []);
});

test("past 32 KiB the files are cut, with a warning that names the file", async () => {
  const ws = await mkdtemp(join(tmpdir(), "kesher-guide-budget-"));
  await writeFile(join(ws, "AGENTS.md"), "a".repeat(30_000));
  await writeFile(join(ws, "CLAUDE.md"), "b".repeat(5_000));
  const g = await readProjectGuides(ws);
  assert.equal(g.files[1]?.truncated, true);
  assert.equal(g.files[1]?.includedBytes, GUIDE_BUDGET_BYTES - 30_000);
  assert.match(g.warnings[0] ?? "", /CLAUDE\.md was cut to \d+ of 5000 bytes/);
  assert.match((await readProjectGuide(ws)) ?? "", /^\[KesherAI security note: CLAUDE\.md was cut/);
});
