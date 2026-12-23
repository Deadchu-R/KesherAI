import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classifyHookRisk, importClaudeHooks } from "./claude-hook-importer.js";

const hook = (event: string, command: string) => ({ [event]: [{ matcher: "Bash", hooks: [{ type: "command", command }] }] });

test("importClaudeHooks reads three layers, tags sources and flags missing jq/scripts", async () => {
  const root = await mkdtemp(join(tmpdir(), "hookimp-"));
  const home = join(root, "home");
  const repo = join(root, "repo");
  const bin = join(root, "bin");
  await mkdir(join(home, ".claude"), { recursive: true });
  await mkdir(join(repo, ".claude"), { recursive: true });
  await mkdir(bin, { recursive: true });
  await writeFile(join(bin, "node"), "");
  await writeFile(join(bin, "tee"), "");
  await writeFile(join(repo, "ok.js"), "");
  await writeFile(join(home, ".claude", "settings.json"), JSON.stringify({ hooks: hook("PreToolUse", "jq .tool_name | tee log.txt") }));
  await writeFile(join(repo, ".claude", "settings.json"), JSON.stringify({ hooks: { ...hook("PostToolUse", "node ok.js"), Stop: [{ hooks: [{ type: "command", command: "node gone.js" }] }] } }));
  await writeFile(join(repo, ".claude", "settings.local.json"), JSON.stringify({ hooks: hook("Notification", "node ok.js; sudo reboot") }));
  const all = await importClaudeHooks({ home, repo, pathEnv: bin, exts: [""] });
  assert.deepEqual(all.map((h) => h.source), ["user-global", "repo-committed", "repo-committed", "repo-local"]);
  assert.deepEqual(all[0]!.missing, ["jq"]);
  assert.deepEqual(all[1]!.missing, []);
  assert.deepEqual(all[2]!.missing, ["gone.js"]);
  assert.equal(all[3]!.risk, "high");
  assert.deepEqual(all[3]!.missing, ["sudo"]);
  assert.equal(all.filter((h) => h.source === "user-global").length, 1);
});

test("importClaudeHooks without a repo reads only the global file, and bad JSON is skipped", async () => {
  const home = await mkdtemp(join(tmpdir(), "hookimp-"));
  await mkdir(join(home, ".claude"), { recursive: true });
  await writeFile(join(home, ".claude", "settings.json"), "{ not json");
  assert.deepEqual(await importClaudeHooks({ home }), []);
});

test("classifyHookRisk separates low, medium and high", () => {
  assert.equal(classifyHookRisk("node check.js").risk, "low");
  assert.equal(classifyHookRisk("git push origin x").risk, "medium");
  assert.equal(classifyHookRisk("sudo rm -rf /").risk, "high");
});
