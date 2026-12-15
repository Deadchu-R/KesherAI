import assert from "node:assert/strict";
import test from "node:test";
import { agentStatus } from "./agent-runtimes.js";

const host = {
  platform: "win32" as const,
  env: { PATH: "C:\\bin" },
  home: "C:\\home",
  node: "node",
  exists: (file: string) => file === "C:\\bin\\claude.exe",
};

test("agent status reports the npm entry point and native binary with their versions", async () => {
  const script = "C:\\bin\\node_modules\\@openai\\codex\\bin\\codex.js";
  const exists = (file: string) => host.exists(file) || file === "C:\\bin\\codex.cmd" || file === script;
  const status = await agentStatus({ ...host, exists }, (cli) => async (args) => {
    assert.deepEqual(args, ["--version"]);
    return { code: 0, out: cli.program === "node" ? "codex-cli 0.99.0" : "2.1.0 (Claude Code)" };
  });
  assert.equal(status, `Codex CLI: ${script} (0.99.0)\nClaude Code: C:\\bin\\claude.exe (2.1.0)`);
});

test("agent status distinguishes missing binaries from failed version probes", async () => {
  const status = await agentStatus(host, () => async () => ({ code: 1, out: "error 1.2.3" }));
  assert.equal(status, "Codex CLI: not found\nClaude Code: C:\\bin\\claude.exe (version unavailable)");
});
