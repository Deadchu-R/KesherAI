/** Golden cases for agent/acp.rs (K115): the project guide, path rules and skills an outside editor gets. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { readAcpProjectContext } from "../../../packages/agent/src/acp-server.js";
import { writeGolden } from "../golden.mjs";

const hidden = String.fromCodePoint(0x200b, 0x202e, 0x200f, 0xe0041, 0x200b);
const skill = (matter: string) => `---\n${matter}\n---\nbody`;
const projects: Record<string, string>[] = [
  {},
  { "CLAUDE.md": `${String.fromCodePoint(0xfeff)}Use tabs.` },
  {
    "AGENTS.md": `Rules${hidden} here.\n`,
    "docs/rules/web.md": `---\npaths:\n  - "apps/web/**"\n  - src/*.ts\n---\n\nSpeak${hidden} Hebrew.\n`,
    "docs/rules/notes.md": "no front matter",
    ".claude/rules/a.md": "---\r\npaths: [a/**, 'b/**']\r\n---\r\nBody.",
    "docs/skills/one/SKILL.md": skill(`name: "zeta"\ndescription: Does${hidden} a thing`),
    "docs/skills/two/SKILL.md": skill("description: 'no name here'"),
    "docs/skills/none/SKILL.md": skill("name: quiet"),
    ".claude/skills/again/SKILL.md": skill("name: zeta\ndescription: second of its name"),
    ".claude/skills/upper/SKILL.md": skill("name: Alpha\r\ndescription: first by name"),
  },
];

async function main(): Promise<void> {
  const cases: unknown[] = [];
  for (const files of projects) {
    const workspace = mkdtempSync(join(tmpdir(), "kesher-acp-"));
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(workspace, path)), { recursive: true });
      writeFileSync(join(workspace, path), text);
    }
    const context = await readAcpProjectContext(workspace);
    cases.push({ fn: "context", in: files, out: { ...context, workspace: "ws" } });
    rmSync(workspace, { recursive: true, force: true });
  }
  writeGolden("agent-acp", cases);
}
void main();
