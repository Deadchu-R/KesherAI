import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readProjectGuide, readProjectGuideChecked } from "./prompt.js";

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
