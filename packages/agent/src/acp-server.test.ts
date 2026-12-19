import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { readAcpProjectContext, readHead, SKILL_HEAD_BYTES } from "./acp-server.js";

test("an ACP server reads only the start of a SKILL.md: a huge one still gives its name and description", async () => {
  const dir = await mkdtemp(join(tmpdir(), "acp-skills-"));
  try {
    await mkdir(join(dir, "docs", "skills", "big"), { recursive: true });
    await writeFile(join(dir, "docs", "skills", "big", "SKILL.md"), `---\nname: big-one\ndescription: Made-up test skill\n---\n${"body ".repeat(SKILL_HEAD_BYTES)}`);
    const ctx = await readAcpProjectContext(dir);
    assert.deepEqual(ctx.skills, [{ name: "big-one", description: "Made-up test skill" }]);
    const head = await readHead(join(dir, "docs", "skills", "big", "SKILL.md"), 16);
    assert.equal(head, "---\nname: big-on");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
