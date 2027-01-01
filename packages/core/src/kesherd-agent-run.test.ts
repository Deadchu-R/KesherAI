import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { GEMINI_CODE_DEFAULTS, GHOSTCLI_DEFAULTS, type InboxSettings, type InboxTaskView } from "@kesher/shared";
import { checkAgentFiles, checkAgentRun, checkResearchModel, planAgentRun } from "./kesherd-agent-run.js";

const SETTINGS = { ghostcli: { ...GHOSTCLI_DEFAULTS, goodHoursOnly: false }, geminiCode: { ...GEMINI_CODE_DEFAULTS, freeTrainingOk: true } } as Partial<InboxSettings>;
const ME = { username: "someone", home: "/home/someone" };
const GEMINI = GEMINI_CODE_DEFAULTS.model;
const task = (over: Record<string, unknown> = {}) =>
  ({ id: "t-1", title: "Add a clear button", goal: "Add a button that empties the list.", kind: "code", size: "S", risk: "low", allowedPaths: ["apps/web/list/**"], forbiddenPaths: [], ...over }) as unknown as InboxTaskView;
const connection = (ready = true) => ({ ready: () => ready, models: async () => ["ghostcli/claude-sonnet-5", "ghostcli/claude-opus-5.5"] });
const coder = (ready = true) => ({ ready: () => true, models: async () => [], free: { ghostcli: connection(ready), gemini: connection(ready) }, run: async () => ({ text: "" }) });
const plan = (agent: string, t = task(), prompt = "Add the button.", settings = SETTINGS, ready = true) => planAgentRun({ agent, task: t, prompt }, settings, coder(ready), ME);

/** Text and tasks that must not leave for a third party. */
const SENSITIVE: Array<[string, InboxTaskView, string]> = [
  ["an email address in the prompt", task(), "Write to dana.levi@gmail.com about it."],
  ["the home folder in the prompt", task(), "Read /home/someone/notes.txt first."],
  ["a key in the prompt", task(), `Use ${"sk-ant-api03-"}${"a1B2c3D4".repeat(8)} here.`],
  ["a security topic", task({ goal: "Fix the password check." }), "Fix it."],
  ["a high risk", task({ risk: "high" }), "Do it."],
  ["no path limit", task({ allowedPaths: [] }), "Do it."],
  ["a sensitive path", task({ allowedPaths: ["packages/core/src/auth/**"] }), "Do it."],
  ["a mark of private data", task({ sensitivity: { level: "sensitive", reasons: ["private data"], at: 1 } }), "Do it."],
];

test("a plain task is planned on the agent's own models", async () => {
  const gh = await plan("ghostcli");
  assert.ok("models" in gh);
  assert.ok(gh.models.length && gh.models.every((m) => m.id.startsWith("ghostcli/") && m.mayTrain));
  assert.deepEqual(await plan("gemini-code"), { models: [{ id: GEMINI, mayTrain: true }], thinking: "low" });
});

test("nothing sensitive is planned or sent, for either agent", async () => {
  for (const [why, t, prompt] of SENSITIVE) {
    for (const [agent, model] of [["ghostcli", "ghostcli/claude-sonnet-5"], ["gemini-code", GEMINI]] as const) {
      const p = await plan(agent, t, prompt);
      assert.ok(!("models" in p), `${agent}, ${why}: ${JSON.stringify(p)}`);
      assert.throws(() => checkAgentRun({ agent, task: t, prompt, model, run: { executor: agent, taskId: t.id } }, SETTINGS, ME), /may not use/, `${agent}, ${why}`);
    }
  }
});

test("Gemini code keeps the training rules: the setting, the size and research", async () => {
  const off = { ...SETTINGS, geminiCode: GEMINI_CODE_DEFAULTS };
  assert.match((await plan("gemini-code", task(), "Do it.", off) as { refuse: string }).refuse, /may train is off/);
  assert.equal((await plan("gemini-code", task({ size: "L" })) as { claude: boolean }).claude, true);
  assert.ok("wait" in (await plan("gemini-code", task({ kind: "research" }))));
});

test("GhostCLI research is planned and sent only when nothing in it is sensitive", async () => {
  assert.ok("models" in (await plan("ghostcli", task({ kind: "research" }), "Compare editors.")));
  checkResearchModel("Compare editors.", "ghostcli/claude-sonnet-5", SETTINGS, ME);
  for (const [why, t, prompt] of SENSITIVE) {
    const p = await plan("ghostcli", { ...t, kind: "research" }, prompt);
    // It fails with the reason rather than move to Claude Code.
    assert.equal("refuse" in p && p.claude, false, why);
  }
  assert.throws(() => checkResearchModel("Write to dana.levi@gmail.com about it.", "ghostcli/claude-sonnet-5", SETTINGS, ME), /may not send/);
  assert.throws(() => checkResearchModel("Compare editors.", "gemini-2.5-pro", SETTINGS, ME), /may not send/);
});

test("without a connection the task waits with the app's note", async () => {
  assert.deepEqual(await plan("ghostcli", task(), "Do it.", SETTINGS, false), { wait: "Waiting for the GhostCLI connection: add it with your key (Settings > Connections)." });
  assert.deepEqual(await plan("gemini-code", task(), "Do it.", SETTINGS, false), { wait: "Waiting for the Gemini connection: add your free key (Settings > Connections)." });
});

test("a run is sent only as it was planned", () => {
  const run = (over: Record<string, unknown>) => () => checkAgentRun({ agent: "ghostcli", task: task(), prompt: "Do it.", model: "ghostcli/claude-sonnet-5", run: { executor: "ghostcli", taskId: "t-1" }, ...over }, SETTINGS, ME);
  assert.doesNotThrow(run({}));
  assert.doesNotThrow(run({ agent: "gemini-code", model: GEMINI, run: { executor: "gemini-code", taskId: "t-1" } }));
  for (const over of [{ task: undefined }, { run: { executor: "ghostcli", taskId: "t-2" } }, { model: GEMINI }, { model: "openrouter/some/model" }, { agent: "codex" }, { agent: "gemini-code", model: "gemini/gemini-9-pro", run: { executor: "gemini-code", taskId: "t-1" } }]) {
    assert.throws(run(over), /may not use/, JSON.stringify(over));
  }
});

test("a run that names no agent never reaches the relay or another free service", () => {
  assert.doesNotThrow(() => checkAgentRun({ model: "opencode-go/mimo-v2.6-pro", prompt: "p" }, SETTINGS, ME));
  for (const model of ["ghostcli/claude-sonnet-5", GEMINI, "openrouter/some/model:free"]) assert.throws(() => checkAgentRun({ model, prompt: "p" }, SETTINGS, ME), /may not use/, model);
});

test("a run that names no agent gets only the plan's models", () => {
  for (const model of ["anthropic/claude-opus-5.5", "openai/gpt-6", "gemini/gemini-9-pro", "mimo-v2.6-pro", ""]) assert.throws(() => checkAgentRun({ model, prompt: "p" }, SETTINGS, ME), /may not use/, model);
});

test("a free service gets an OpenCode Go run only with a task it may get", () => {
  const open = { ...SETTINGS, opencode: { freeTrainingOk: true } } as typeof SETTINGS;
  const run = (model: string, over: Record<string, unknown> = {}, settings = open) => () => checkAgentRun({ model, task: task(), prompt: "Do it.", ...over }, settings, ME);
  // A service that does not train, and one that may (the setting allows it and the task is plain).
  assert.doesNotThrow(run("zai/glm-4.7-flash"));
  assert.doesNotThrow(run("mistral/devstral-small-latest"));
  const off = { ...SETTINGS, opencode: { freeTrainingOk: false } } as typeof SETTINGS;
  assert.doesNotThrow(run("zai/glm-4.7-flash", {}, off));
  for (const model of ["mistral/devstral-small-latest", "opencode-go/mimo-contributor-free"]) {
    assert.throws(run(model, {}, off), /may not use/, model);
    assert.throws(run(model, { task: undefined }), /may not use/, model);
    for (const [why, t, prompt] of SENSITIVE) assert.throws(run(model, { task: t, prompt }), /may not use/, `${model}, ${why}`);
  }
  assert.throws(run("openrouter/openai/gpt-5"), /may not use/);
  assert.throws(run("anthropic/claude-opus-5.5"), /may not use/);
  assert.throws(run("zai/glm-4.7-flash", {}, { ...SETTINGS, opencode: { useFree: false } } as typeof SETTINGS), /may not use/);
});

test("a GhostCLI run is not sent when a file it will likely read would stop it", async () => {
  const repo = await mkdtemp(join(tmpdir(), "kesher-preread-"));
  const git = (cwd: string, args: string[]) => new Promise<{ code: number; out: string }>((done) => execFile("git", args, { cwd }, (e, out, err) => done({ code: e ? 1 : 0, out: e ? err : out })));
  try {
    const file = join(repo, "apps/web/list/keys.ts");
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `export const key = "${"sk-ant-api03-"}${"a1B2c3D4".repeat(8)}";\n`);
    for (const args of [["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-q", "-m", "one"]]) assert.equal((await git(repo, args)).code, 0, args.join(" "));
    const run = (over: Record<string, unknown> = {}, goal = "Change apps/web/list/keys.ts.") => checkAgentFiles({ agent: "ghostcli", task: task({ goal }), model: "ghostcli/claude-sonnet-5", worktree: repo, ...over }, repo, git);
    await assert.rejects(run(), /^Error: Privacy guard: skip: apps\/web\/list\/keys\.ts holds /);
    // As the app's runner: only GhostCLI is looked at first, and not a task locked to it.
    await run({ task: task({ goal: "Change apps/web/list/keys.ts.", onlyThis: true }) });
    await run({ agent: "gemini-code", model: GEMINI });
    await writeFile(file, "export const key = undefined;\n");
    assert.equal((await git(repo, ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false", "commit", "-qam", "two"])).code, 0);
    await run();
  } finally {
    await rm(repo, { recursive: true, force: true });
  }
});
