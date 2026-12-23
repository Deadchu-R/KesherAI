/** Golden cases for agent/finish.rs (K110). Made-up data only. */
import { AgentSession, proposedCommand } from "../../../packages/agent/src/session.js";
import { parseReview, reviewPrompt } from "../../../packages/agent/src/reviewer.js";
import { writeGolden } from "../golden.mjs";

/* eslint-disable @typescript-eslint/no-explicit-any */
const proto = AgentSession.prototype as any;
const cases: unknown[] = [];
const add = (fn: string, input: unknown, out: unknown) => cases.push({ fn, in: input, out: out ?? null });
const at = "2026-01-01T00:00:00.000Z";
const events = (list: Array<Record<string, unknown>>) => list.map((e, i) => ({ ...e, seq: i + 1, at }));
const result = (name: string, ok: boolean, output = "") => ({ type: "tool_result", name, ok, output });
const user = (text: string) => ({ type: "user", text });

for (const list of [
  [user("a"), result("run_command", true, "Exit code 0.")],
  [user("a"), result("write_file", true)],
  [user("a"), result("edit_file", true), result("run_command", true, "l1\nl2\nl3\nl4\nl5\nl6\nExit code 0.\n")],
  [user("a"), result("edit_file", true), result("run_command", true, "boom\nExit code 2.")],
  [user("a"), result("edit_file", true), result("run_command", false, "Exit code 0.")],
  [user("a"), result("write_file", true), result("run_command", true, "no code")],
  [result("write_file", true), user("b")],
]) add("verification", events(list), proto.verificationOfRun.call({ events: events(list) }));

for (const text of [
  "I'll run `pnpm test` now.",
  "Let me check:\n```bash\nnpm run build\n```",
  "Next, I will verify with ``` cargo test --all ```",
  "Now I should re-run `tsc -p .`",
  "I will run `rm -rf x`",
  "run `pnpm test`",
  "I need to execute `golang` and then `go vet`",
  "אני אריץ `pnpm test`",
]) add("proposed", text, proposedCommand(text));

const tools = new Set(["build_executable", "run_command"]);
for (const [list, final, unsupported] of [
  [[user("make it an exe")], "done", false],
  [[user("make it an exe"), result("build_executable", false)], "done", false],
  [[user("make it an exe"), result("build_executable", true), user("thanks")], "done", false],
  [[user("is llama-server.exe running?")], "yes", false],
  [[user("אני רוצה קובץ הרצה")], "done", false],
  [[user("turn this into an executable please")], "done", false],
  [[user("hi")], "I'll run `pnpm test`.", false],
  [[user("hi")], "Save the code and open a terminal.", false],
  [[user("hi")], "שמור את הקוד בקובץ", false],
  [[user("hi")], "All good.", false],
  [[user("make an exe")], "done", true],
  [[], "I'll run `pnpm test`.", false],
] as Array<[Array<Record<string, unknown>>, string, boolean]>) {
  const fake = { toolsUnsupported: unsupported, events: events(list), tools, nudgedCommands: new Set<string>() };
  add("unfinished", { events: events(list), final, unsupported }, proto.unfinished.call(fake, final, 0));
}

const messages = [
  { role: "user", content: "fix it" },
  { role: "assistant", content: "", toolCalls: [{ id: "1", name: "read_file", arguments: { path: "a.ts", n: 3 } }] },
  { role: "tool", content: "line one\n\n  line two " + "x".repeat(500), toolCallId: "1" },
  { role: "assistant", content: "done" },
];
for (const [list, request] of [[messages, "fix it"], [messages, "other"], [[messages[0]], "fix it"]] as const) {
  add("brief", { messages: list, request, answer: "ok" }, proto.reviewBrief.call({ messages: list }, request, "ok"));
}

for (const r of [
  { tool: "run_command", command: "pnpm  test", input: {}, asked: ["run the\n tests", "please"], folder: "/w" },
  { tool: "write_file", input: { path: "a", content: "y".repeat(3000) }, asked: [] },
]) add("prompt", r, reviewPrompt(r));

for (const text of [
  "ALLOW: part of the request", "ask - not sure", "<think>ALLOW</think>ASK: hm", "I think\nAllow – fine\nmore",
  "**ALLOW** safe", "maybe", "ALLOWED", "ASK\n\nbecause", "<THINK>x</THINK>  allow:" + "z".repeat(300),
]) add("review", text, parseReview(text));

writeGolden("agent-finish", cases);
