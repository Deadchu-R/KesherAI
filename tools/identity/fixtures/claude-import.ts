/** Golden cases for claude_import.rs (CP6.1): claude-import.ts. A made-up home folder and recording stores only. */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { importFromClaude, scanClaude, type ImportDeps } from "../../../packages/core/src/claude-import.js";
import { ExtensionStore } from "../../../packages/core/src/mcpb.js";
import { writeGolden } from "../golden.mjs";

const md = (front: string[], body = "Do the thing.") => ["---", ...front, "---", body, ""].join("\n");
const desk = "AppData/Roaming/Claude";
const files: Record<string, string> = {
  [`${desk}/claude_desktop_config.json`]: JSON.stringify({ mcpServers: { linear: { command: "npx", args: ["-y", "mcp-remote", "https://mcp.example.test/mcp", "--header", "X-K: v"] }, notes: { command: "node", args: ["notes.js"], env: { KEY: "made-up" } }, same: { command: "node", args: ["same.js"] }, remote: { url: "https://user:pw@Example.test:8443/mcp?a=1" }, plain: { url: "http://127.0.0.1:80/x" }, bare: { command: "tool" } } }),
  [`${desk}/Claude Extensions/ext1/manifest.json`]: JSON.stringify({ name: "Notes Ext!", version: "0.3.0", user_config: { token: { type: "string", sensitive: true }, folder: { type: "directory" } } }),
  [`${desk}/Claude Extensions/ext1/server/index.js`]: "// server",
  [`${desk}/Claude Extensions Settings/ext1.json`]: JSON.stringify({ userConfig: { token: "made-up-ref", folder: "/notes", more: 3 } }),
  [`${desk}/Claude Extensions/ext2/manifest.json`]: JSON.stringify({ display_name: "A very long name ".repeat(8), name: 5 }),
  [`${desk}/Claude Extensions/ext3/manifest.json`]: JSON.stringify({ name: "שלום כלי" }),
  [`${desk}/Claude Extensions/nomanifest/readme.txt`]: "x",
  ".config/Claude/Claude Extensions/lin/manifest.json": JSON.stringify({}),
  "AppData/Local/Packages/Claude_abc/LocalCache/Roaming/Claude/Claude Extensions/store/manifest.json": JSON.stringify({ name: "store-ext" }),
  ".claude/skills/pdf-fill/SKILL.md": md(["name: pdf-fill", "description: Fill PDF forms"]),
  ".claude/skills/pdf-fill/extra.txt": "x",
  ".claude/skills/Zed/SKILL.md": md(["description: \"\""]),
  ".claude/skills/broken/SKILL.md": "no frontmatter",
  ".claude/skills/empty/readme.md": "x",
  ".claude/skills/taken/SKILL.md": "---\r\ndescription: 'quoted'\r\n---\r\nSteps",
  ".claude/commands/review.md": md(["description: \"Review code\""], "Review $ARGUMENTS"),
  ".claude/commands/Big Command!!.md": "Just text, no frontmatter.",
  ".claude/commands/_under.md": md(["other: 1"], "   "),
  ".claude/commands/פקודה.md": md(["description:"], "body"),
  ".claude/commands/skip.txt": "x",
  ".claude/commands/empty.md": "",
  ".claude/agents/reviewer.md": md(["name: Code Reviewer", "description: Reviews code.", "tools: Read, Grep", "model: opus", "background: TRUE", "maxTurns: 100"]),
  ".claude/agents/writer.md": md(["description : \"Writes files\"", "tools: [\"Edit\", 'Bash']"]),
  ".claude/agents/one.md": md(["name: Solo", "description: One thing lost.", "model: vendor/model"]),
  ".claude/agents/plain.md": md(["name: Taken Persona", "description: Plain.", "model: sonnet", "steps: 0.2"]),
  ".claude/agents/kept.md": md(["name: Kept", "description: Nothing lost.", "model: unknown", "maxminutes: none"]),
  ".claude/agents/broken.md": "nothing here",
  ".claude/agents/nobody.md": md(["name: x", "description: y"], "  "),
  ".claude/plugins/installed_plugins.json": JSON.stringify({ version: 2, plugins: { "acme@market": [{ installPath: "<home>/.claude/plugins/cache/acme", version: "1.0.0" }], "Older": { installPath: "<home>/old" }, "nopath@m": [{}], "@m": [{ installPath: "x" }], "none@m": [] } }),
  ".claude/plugins/known_marketplaces.json": JSON.stringify({ market: { source: { source: "github", repo: "acme/market.git" } }, web: { source: { url: "https://git.example.test/a/b.git" } }, have: { source: { source: "github", repo: "acme/have" } }, plainhttp: { source: { url: "http://example.test/a" } }, user: { source: { url: "https://u@example.test/a" } }, dash: { source: { url: "-x" } }, none: {} }),
  "skills-kept/taken/SKILL.md": "x",
};

type Calls = Array<[string, unknown]>;
/** Recording stores: what each side is told to do is compared. */
function deps(home: string, calls: Calls, personas: boolean, clean: (s: string) => string): ImportDeps {
  const servers = [{ id: "linear", url: "https://other.example.test/mcp" }, { id: "s", command: "node", args: ["same.js"] }, { id: "t", command: "tool" }] as Array<Record<string, unknown>>;
  const saved = ["Taken Persona"];
  const say = (name: string, value: unknown) => void calls.push([name, value]);
  return {
    home,
    env: { APPDATA: join(home, "AppData", "Roaming") },
    skillsDir: join(home, "skills-kept"),
    mcp: { load: async () => undefined, list: () => servers, upsert: async (c: Record<string, unknown>) => { say("mcp", c); servers.push(c); } },
    extensions: { list: async () => [{ id: ExtensionStore.idOf("store-ext") }], installFiles: async (f: Map<string, Uint8Array>, settings: unknown) => { say("extension", { files: [...f.keys()].sort(), settings }); return { approved: calls.length % 2 === 0, ready: f.size > 1 }; } },
    plugins: {
      list: async () => [{ name: "older" }],
      marketplaces: async () => [{ name: "have" }],
      addMarketplace: async (source: string) => { say("marketplace", source); if (source.includes("git.example")) throw new Error("Could not clone it."); },
      installFolder: async (dir: string) => { say("plugin", clean(dir)); return dir.endsWith("old") ? { hooks: "none", mcp: "needs-approval" } : { hooks: "none", mcp: "none" }; },
    },
    prompts: { list: async () => [{ command: "review" }], save: async (p: unknown) => { say("prompt", p); if ((p as { command: string }).command === "פקודה") throw new Error("Not saved."); } },
    ...(personas ? { personas: { list: async () => saved.map((name) => ({ name })), save: async (p: { name: string }) => { say("persona", p); saved.push(p.name); } } } : {}),
  } as unknown as ImportDeps;
}

const home = mkdtempSync(join(tmpdir(), "claude-import-"));
const slashed = home.replace(/\\/g, "/");
for (const [name, text] of Object.entries(files)) {
  mkdirSync(dirname(join(home, name)), { recursive: true });
  writeFileSync(join(home, name), text.replaceAll("<home>", slashed));
}
const clean = (s: string) => s.replace(/\\/g, "/").replaceAll(slashed, "<home>");
const cases: unknown[] = [{ fn: "files", files }];
for (const personas of [true, false]) {
  const calls: Calls = [];
  const items = await scanClaude(deps(home, calls, personas, clean));
  cases.push({ fn: "scan", personas, out: items });
  const ids = [...items.map((i) => i.id), "skill:ghost", "skill:ghost", items[0]!.id];
  const results = await importFromClaude(deps(home, calls, personas, clean), ids);
  // The copies of the skills are real: what was copied is the record of those calls.
  const copied = readdirSync(join(home, "skills-kept")).filter((n) => n !== "taken").sort();
  for (const name of copied) {
    readFileSync(join(home, "skills-kept", name, "SKILL.md"));
    calls.push(["skill", { from: clean(relative(home, join(home, ".claude", "skills", name))), name }]);
    rmSync(join(home, "skills-kept", name), { recursive: true, force: true });
  }
  cases.push({ fn: "import", personas, ids, out: results, calls });
}
rmSync(home, { recursive: true, force: true });
writeGolden("claude-import", cases);
