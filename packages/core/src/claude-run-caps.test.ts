import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claudeArgs, runClaude, type ClaudeRunEnd } from "./claude-exec.js";
import { TaskInbox } from "./inbox-runner.js";

const FAKE_CLAUDE = `
process.stdin.once("data", () => {
  const turns = process.argv[process.argv.indexOf("--max-turns") + 1];
  const send = (line) => process.stdout.write(JSON.stringify(line) + "\\n");
  for (let i = 1; i <= 3; i++) {
    send({ type: "assistant", message: { id: "m" + i, usage: { input_tokens: 100, cache_read_input_tokens: 300 } } });
  }
  if (turns === "30") {
    send({ type: "result", subtype: "error_max_turns", is_error: true, num_turns: 30 });
  } else {
    // A runner that misses the token cap will receive a successful result.
    setTimeout(() => send({ type: "result", subtype: "success", result: "Finished." }), 2_000);
  }
});
process.stdin.on("end", () => process.exit(0));
`;

for (const scenario of [
  { name: "token", maxTokens: 1000, maxTurns: 80, note: /Stopped at the token cap \(1,200 of 1,000 tokens/ },
  { name: "turn", maxTokens: 0, maxTurns: 30, note: /Stopped at the turn cap \(30 turns\)/ },
]) {
  test(`Claude inbox stops a fake CLI run at the ${scenario.name} cap`, { timeout: 15_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "kesher-claude-caps-"));
    const file = join(root, "inbox.json");
    const cli = join(root, "claude.cjs");
    const id = "c-20261223-01";
    const sha = "a".repeat(40);
    let end: ClaudeRunEnd | undefined;
    try {
      mkdirSync(join(root, ".git"));
      writeFileSync(cli, FAKE_CLAUDE);
      writeFileSync(file, JSON.stringify({ tasks: [{
        id, title: "Add a clear button", goal: "Add a clear button.", from: "hub", executor: "claude", runBy: "claude",
        status: "waiting", risk: "medium", base: "origin/main", branch: "", allowedPaths: ["apps/**"],
        forbiddenPaths: [], check: "", maxMinutes: 5, maxFiles: 5,
      }] }));
      const inbox = new TaskInbox({
        file,
        settings: () => ({ enabled: true, repo: root, claude: { maxTokens: scenario.maxTokens, maxTurns: scenario.maxTurns } }),
        git: async (_cwd, args) => {
          if (args.includes("--show-toplevel")) return { code: 0, out: root };
          if (args.includes("--git-common-dir")) return { code: 0, out: ".git" };
          if (args.includes("rev-parse")) return { code: 0, out: sha };
          if (args[0] === "worktree" && args[1] === "add") mkdirSync(args[args.length - 2]!, { recursive: true });
          return { code: 0, out: "" };
        },
        run: async () => ({ code: 1, out: "Unexpected command" }),
        startAgent: async () => assert.fail("Antigravity must not start for a Claude task"),
        notify: () => undefined,
        busy: async () => ({ free: true, reasons: [] }),
        claude: {
          check: async () => ({ installed: true, loggedIn: true, account: "subscription" }),
          quota: async () => undefined,
          run: async ({ worktree, prompt, commands, maxTurns, signal, onEvent }) => {
            end = await runClaude({
              cli: { program: process.execPath, pre: [cli] },
              cwd: worktree, prompt, env: {}, signal, onEvent,
              args: claudeArgs({ settings: "settings.json", commands, maxTurns }),
              spawn: (program, args, options) => {
                const child = spawn(program, args, { ...options, windowsHide: true });
                // The fixture has no descendants, so the runner can kill it directly without Windows taskkill.
                Object.defineProperty(child, "pid", { value: undefined });
                return child;
              },
            });
            return end;
          },
        },
      });
      await inbox.run(id, { here: true });
      await inbox.idle();
      const task = await inbox.task(id);
      assert.match(task.note ?? "", scenario.note);
      assert.notEqual(task.status, "done");
      assert.ok(end);
      if (scenario.name === "token") {
        assert.equal(end.result, undefined, "the CLI was stopped before it could report success");
        assert.notEqual(end.code, 0);
      } else {
        assert.equal(end.result?.subtype, "error_max_turns");
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
