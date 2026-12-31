/**
 * R186: what claude-plugin.ts gives, recorded for apps/kesherd/crates/kesher-core/tests/claude_plugin.rs.
 * `KESHER_GOLDEN_WRITE=1` writes the fixture again. Made-up plugins only.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inlineParts, insidePlugin, loadPlugin, overlayManifest, parseHooks, parseMcpServers, summarizeInline, withPluginRoot } from "./claude-plugin.js";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";

const HOOKS = {
  hooks: {
    PreToolUse: [{ matcher: " Bash ", hooks: [{ type: "command", command: "echo ${CLAUDE_PLUGIN_ROOT}", timeout: 2.5, onFailure: "block" }, { type: "prompt", prompt: "בדוק", onFailure: "block" }, { type: "agent", prompt: "look" }, { type: "http" }] }],
    SessionStart: [{ hooks: [{ type: "prompt", prompt: "x" }, { type: "command", command: "go", timeoutMs: 1234.5 }, { type: "command", command: " " }] }],
    Unknown: [{ hooks: [] }],
    Stop: "no",
  },
};
const SERVERS = {
  mcpServers: {
    one: { command: " node ", args: ["a", 1, "b"], env: { A: "made-up", B: 2 } },
    two: { url: "https://example.invalid/mcp", headers: { H: "v" } },
    three: { url: "ftp://example.invalid" },
    "bad name": { command: "x" },
    "7": { command: "seven" },
    four: null,
  },
};
const INLINES: Array<Record<string, unknown>> = [
  {},
  { other: 1 },
  { version: "2.0.0", description: "תוסף", skills: ["./a", "./b"], commands: "./c", agents: "  ", hooks: HOOKS, mcpServers: SERVERS, userConfig: { key: { type: "string" } } },
  { hooks: { Stop: [] }, mcpServers: { a: 1 }, commands: { x: {}, y: {} } },
];

const PLUGINS: Array<{ fallback: string; inline?: Record<string, unknown>; files: Record<string, string> }> = [
  { fallback: "My Plugin!", files: {} },
  {
    fallback: "full",
    files: {
      ".claude-plugin/plugin.json": JSON.stringify({ name: " Full Kit ", version: "1.0.0", description: "made-up", author: { name: "A" }, homepage: "https://example.invalid", agents: ["./agents", "../out"], userConfig: { token: { type: "string", title: "T" } }, dependencies: ["base@market", { name: "Other Thing", version: "^1" }], outputStyles: "x" }),
      "skills/good/SKILL.md": "---\nname: good\ndescription: Does a thing\nlicense: MIT\n---\nBody",
      "skills/bare/SKILL.md": "no frontmatter",
      "skills/Also/SKILL.md": "---\ndescription: \"Second\"\n---\nBody",
      "commands/run.md": "---\ndescription: Run it\nargument-hint: <file>\n---\nRun $ARGUMENTS",
      "commands/Zeta.md": "# Title line\n\nText",
      "commands/_first.md": "Under",
      "commands/sub/deep.md": "Deep one",
      "commands/empty.md": "---\ndescription: nothing\n---\n",
      "commands/not-md.txt": "no",
      "agents/review.md": "---\nname: reviewer\ndescription: Reviews\n---\nReview the change.",
      "agents/broken.md": "no header",
      "hooks/hooks.json": JSON.stringify(HOOKS),
      ".mcp.json": JSON.stringify(SERVERS),
      ".lsp.json": "{}",
    },
  },
  { fallback: "broken", files: { ".claude-plugin/plugin.json": "{", "hooks/hooks.json": "{", ".mcp.json": "[", "commands/big.md": "*263168" } },
  {
    fallback: "inline",
    inline: { version: "3", description: "from the market", commands: { hello: { content: "Say hello", description: "Greets" }, file: { source: "./extra/f.md" }, gone: { source: "../f.md" } }, hooks: HOOKS, mcpServers: SERVERS, skills: "../x", userConfig: 5 },
    files: { "extra/f.md": "From a file", "commands/also.md": "Also here", "hooks/hooks.json": JSON.stringify({ Stop: [{ hooks: [{ type: "command", command: "stop" }] }] }), ".mcp.json": JSON.stringify({ extra: { command: "e" } }) },
  },
  { fallback: "conflict", inline: { commands: ["./more"], userConfig: { "bad key!": {} } }, files: { ".claude-plugin/plugin.json": JSON.stringify({ commands: { a: { content: "A" } }, userConfig: { "bad key!": {} } }) } },
];

async function loaded(p: (typeof PLUGINS)[number]): Promise<unknown> {
  const dir = await mkdtemp(join(tmpdir(), "kesher-plugin-"));
  const root = join(dir, "p");
  try {
    await mkdir(root);
    for (const [rel, text] of Object.entries(p.files)) {
      await mkdir(dirname(join(root, rel)), { recursive: true });
      // "*N" stands for a file of N bytes, so the fixture stays small.
      await writeFile(join(root, rel), text.startsWith("*") ? "x".repeat(Number(text.slice(1))) : text);
    }
    const out = await loadPlugin(root, p.fallback, p.inline);
    return JSON.parse(JSON.stringify(out).replaceAll(JSON.stringify(root).slice(1, -1), "{ROOT}").replaceAll("\\\\", "/"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function cases(): Promise<unknown[]> {
  const out: unknown[] = [];
  const add = (op: string, input: unknown, result: unknown) => out.push({ op, in: input, out: result ?? null });
  for (const inline of INLINES) {
    add("inlineParts", inline, inlineParts(inline));
    add("summarize", inline, summarizeInline(inline));
    for (const man of [{}, { version: "1", commands: ["a"], hooks: { A: [] }, agents: "x", skills: { s: 1 } }]) {
      const warnings: string[] = [];
      const merged = overlayManifest(man, inline, (w) => warnings.push(w));
      add("overlay", { man, inline }, { merged, warnings });
    }
  }
  // Around the size limit; only the length is recorded.
  for (const n of [204_782, 204_783]) add("inlineBig", n, inlineParts({ description: "x".repeat(n) }) !== undefined);
  for (const rel of ["", "a", "a/../b", "..", "../p", "../p/x", "/etc", "C:x", "c:/x", "\\x", "a\0b", ".", "שלום"]) {
    const got = insidePlugin("/r/p", rel);
    add("inside", rel, got === undefined ? null : got.replaceAll("\\", "/").replace(/^[A-Za-z]:/, ""));
  }
  for (const json of [HOOKS, HOOKS.hooks, {}, 5, { hooks: 3 }]) {
    const warnings: string[] = [];
    add("hooks", json, { hooks: parseHooks(json, "p", "/r/p", (w) => warnings.push(w)), warnings });
  }
  for (const json of [SERVERS, SERVERS.mcpServers, [], null]) {
    const warnings: string[] = [];
    add("servers", json, { servers: parseMcpServers(json, (w) => warnings.push(w)), warnings });
  }
  for (const text of ["", "a ${CLAUDE_PLUGIN_ROOT}/x $CLAUDE_PLUGIN_ROOT", "$CLAUDE_PLUGIN_ROOTS"]) add("root", text, withPluginRoot(text, "/r/p"));
  for (const p of PLUGINS) add("load", p, await loaded(p));
  return out;
}

test("claude-plugin.ts gives what was recorded for Rust", async () => {
  const now = await cases();
  if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("claude_plugin", now);
  assert.deepEqual(readGolden("claude_plugin").map((c) => JSON.stringify(c)), now.map((c) => JSON.stringify(c)));
});
