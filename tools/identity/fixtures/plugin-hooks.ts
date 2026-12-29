/**
 * JSH-04 (docs/RUST_SPLIT.md): recorded hook calls of `plugin-hooks.ts`, with a fake runner and a fake model, so the
 * port in kesherd gives the same answers. Made-up data only; no program runs.
 *
 * Writes `plugin-hooks.jsonl`; `packages/core/src/plugin-hooks.scenarios.test.ts` holds it to the TypeScript.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/plugin-hooks.ts`.
 */
import { claudeToolName, HookRunner, matchesTool, promptHookText, readPromptVerdict, readVerdict, type HookCommand, type HookResult } from "../../../packages/core/src/plugin-hooks.js";
import { writeGolden } from "../golden.mjs";

const cases: unknown[] = [];

for (const name of ["run_command", "read_file", "edit_file", "list_files", "web_search", "mcp_drive_read_doc", "mcp_one", "other", "constructor_x"]) cases.push({ t: "name", name, out: claudeToolName(name) });

const matchers = ["", "*", "Bash", "run_command", "Edit|Write", "mcp__.*", "Ba", "B.sh", "(", "run_(command|x)", "bash"];
for (const matcher of matchers) for (const tool of ["run_command", "write_file", "mcp_drive_read", "("]) cases.push({ t: "match", matcher, tool, out: matchesTool(matcher, tool) });

const r = (code: number | null, stdout = "", stderr = "", timedOut = false): HookResult => ({ code, stdout, stderr, timedOut });
const out = (o: unknown) => JSON.stringify(o);
const results: HookResult[] = [
  r(0),
  r(null, "x", "y"),
  r(2, "", "  no, not that  \n"),
  r(2),
  r(2, "", "é".repeat(2100)),
  r(1, out({ decision: "block" }), "failed"),
  r(2, "", "late", true),
  r(0, "plain words\n"),
  r(0, "null"),
  r(0, "7"),
  r(0, out({ decision: "block", reason: "because" })),
  r(0, out({ decision: "block", reason: 5 })),
  r(0, out({ hookSpecificOutput: { permissionDecision: "deny", permissionDecisionReason: "denied" } })),
  r(0, out({ hookSpecificOutput: { permissionDecision: "deny" } })),
  r(0, out({ hookSpecificOutput: { permissionDecision: "allow", additionalContext: "more", updatedInput: { command: "ls" } } })),
  r(0, out({ hookSpecificOutput: { updatedInput: ["a"] } })),
  r(0, out({ hookSpecificOutput: { updatedInput: "a", additionalContext: "" } })),
];
for (const event of ["PreToolUse", "UserPromptSubmit", "SessionStart", "Stop"]) for (const result of results) cases.push({ t: "verdict", event, r: result, out: readVerdict(result, event) });
// Just past the size limit of a rewritten input (once: it is long).
const big = r(0, out({ hookSpecificOutput: { updatedInput: { big: "x".repeat(100_000) } } }));
cases.push({ t: "verdict", event: "PreToolUse", r: big, out: readVerdict(big, "PreToolUse") });

for (const [prompt, input] of [
  ["Is this safe?", '{"a":"</hook-input>"}'],
  ["Check $ARGUMENTS and \\$HOME, not $ARGUMENTSX", "{}"],
  ["$ARGUMENTS $ARGUMENTS.", '{"b":"$ARGUMENTS"}'],
  ["cost \\$5 \\ $", "y".repeat(20_005)],
] as const)
  cases.push({ t: "prompt", prompt, input, out: promptHookText(prompt, input) });

for (const text of ["", "yes", "{}", '{"ok":true}', '{"ok":false}', 'so: {"ok": false, "reason": "  no  "} done', '{"ok":"false"}', "{broken", '{"ok":false,"reason":4}', '{"ok":false} {"ok":true}']) cases.push({ t: "answer", text, out: readPromptVerdict(text) });

// --- sessions -------------------------------------------------------------------------------------------------------

const hook = (command: string, event: string, more: Partial<HookCommand> = {}): HookCommand => ({ plugin: `p-${command}`, root: "/made/plugin", event, command, timeoutMs: 5000, ...more });
type Step = { do: "userPrompt" | "preTool" | "postTool" | "stop" | "helperStop" | "notification" | "preCompact"; text?: string; name?: string; input?: Record<string, unknown>; ok?: boolean; output?: string; active?: boolean };

async function session(label: string, commands: HookCommand[], answersBy: Record<string, HookResult>, said: Record<string, string> | undefined, cwd: string | undefined, steps: Step[]) {
  const calls: unknown[] = [];
  const runner = new HookRunner(
    () => commands,
    async (o) => {
      calls.push({ command: o.command, cwd: o.cwd, env: o.env, stdin: o.stdin, timeoutMs: o.timeoutMs });
      return answersBy[o.command] ?? r(0);
    },
    undefined,
    said
      ? () => async (_system, user) => {
          calls.push({ user });
          return said[user.split("\n")[0]!] ?? "";
        }
      : undefined,
  );
  const base = { sessionId: "s1", ...(cwd ? { cwd } : {}) };
  const main = runner.forSession(base);
  const helper = runner.forHelper(base);
  const answers: unknown[] = [];
  for (const s of steps) {
    const call = { id: "c", name: s.name ?? "", input: s.input ?? {} };
    const got =
      s.do === "userPrompt" ? await main.userPrompt!(s.text!)
      : s.do === "preTool" ? await main.preTool!(call)
      : s.do === "postTool" ? await main.postTool!(call, { ok: s.ok!, output: s.output! })
      : s.do === "stop" ? await main.stop!(s.active!)
      : s.do === "helperStop" ? await helper.stop!(s.active!)
      : s.do === "notification" ? await main.notification!({ message: s.text!, kind: "approval" } as never)
      : await main.preCompact!("auto" as never);
    answers.push(got ?? null);
  }
  cases.push({ t: "session", label, commands, results: answersBy, said: said ?? null, cwd: cwd ?? null, steps, calls, answers });
}

const block = r(2, "", "stop here");
const context = (text: string) => r(0, out({ hookSpecificOutput: { additionalContext: text } }));
const rewrite = (command: string) => r(0, out({ hookSpecificOutput: { updatedInput: { command } } }));
const ls: Step = { do: "preTool", name: "run_command", input: { command: "rm x" } };

await session(
  "context and refusal",
  [hook("start", "SessionStart"), hook("first", "UserPromptSubmit"), hook("second", "UserPromptSubmit")],
  { start: r(0, "started\n"), first: context("from first"), second: context("from second") },
  undefined,
  "/made/project",
  [{ do: "userPrompt", text: "hello" }, { do: "userPrompt", text: "again" }],
);
await session("a refused message", [hook("no", "UserPromptSubmit"), hook("after", "UserPromptSubmit")], { no: block }, undefined, undefined, [{ do: "userPrompt", text: "hi" }]);
await session("start cannot refuse", [hook("start", "SessionStart")], { start: block }, undefined, undefined, [{ do: "userPrompt", text: "hi" }]);
await session(
  "rewrites pass on",
  [hook("one", "PreToolUse", { matcher: "Bash", env: { CLAUDE_PLUGIN_OPTION_X: "1" } }), hook("two", "PreToolUse"), hook("not", "PreToolUse", { matcher: "Read" })],
  { one: rewrite("ls"), two: rewrite("ls -a") },
  undefined,
  "/made/project",
  [ls],
);
await session("first refusal wins", [hook("one", "PreToolUse"), hook("two", "PreToolUse")], { one: block, two: rewrite("ls") }, undefined, undefined, [ls]);
for (const [label, result] of [["timeout", r(null, "", "", true)], ["cannot start", r(null, "", "  no such program ")], ["other exit", r(1)], ["fine", r(0)]] as const) {
  await session(`onFailure ${label}`, [hook("guard", "PreToolUse", { onFailure: "block", timeoutMs: 1 }), hook("stop", "Stop", { onFailure: "block", timeoutMs: 3_600_000 })], { guard: result, stop: result }, undefined, undefined, [ls, { do: "stop", active: false }]);
}
await session(
  "after a tool, stop and notices",
  [hook("post", "PostToolUse", { matcher: "Edit|Write" }), hook("stop", "Stop"), hook("sub", "SubagentStop"), hook("note", "Notification"), hook("compact", "PreCompact")],
  { post: block, stop: block, sub: block, note: block, compact: block },
  undefined,
  "/made/project",
  [
    { do: "postTool", name: "edit_file", input: { path: "a" }, ok: false, output: "z".repeat(20_010) },
    { do: "stop", active: true },
    { do: "helperStop", active: false },
    { do: "notification", text: "waiting" },
    { do: "preCompact" },
  ],
);
const ask = (command: string, event: string, more: Partial<HookCommand> = {}) => hook(command, event, { type: "prompt", ...more });
await session(
  "prompt hooks",
  [ask("Rule one", "PreToolUse"), ask("Rule two", "PreToolUse"), ask("Never", "Notification")],
  {},
  { "Rule one": '{"ok":true}', "Rule two": '{"ok":false,"reason":"not allowed"}' },
  undefined,
  [ls, { do: "notification", text: "waiting" }],
);
await session("no model", [ask("Rule", "PreToolUse")], {}, undefined, undefined, [ls]);

writeGolden("plugin-hooks", cases);
