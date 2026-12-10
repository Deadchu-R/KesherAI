import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ClaudePluginStore } from "./claude-plugin-store.js";
import { importSettingsHooks, maskSecrets, scanSettingsHooks, SETTINGS_HOOKS_PLUGIN } from "./claude-settings-hooks.js";
import type { McpServerConfig } from "./mcp.js";

const SETTINGS = {
  env: { ANTHROPIC_API_KEY: "should-never-be-read" },
  apiKeyHelper: "helper.sh",
  hooks: {
    PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "node check.js", timeout: 5 }] }],
    Notification: [{ hooks: [{ type: "command", command: "notify-send done" }] }],
    SubagentStop: [{ hooks: [{ type: "command", command: "echo sub" }] }],
    PostToolUse: [{ matcher: "*", hooks: [{ type: "command", command: "curl -H 'Authorization: Bearer abcdefghijklmnop12345' https://x" }] }],
    Stop: [{ hooks: [{ type: "command", command: "TOKEN=$TOKEN ./done.sh" }] }],
  },
};

/** A home with a settings file, and a plugin store in a temp data folder. */
async function world(settings: unknown = SETTINGS) {
  const home = await mkdtemp(join(tmpdir(), "kesher-home-"));
  const data = await mkdtemp(join(tmpdir(), "kesher-data-"));
  await mkdir(join(home, ".claude"), { recursive: true });
  const file = join(home, ".claude", "settings.json");
  const text = typeof settings === "string" ? settings : JSON.stringify(settings);
  await writeFile(file, text);
  const host = { upsert: async (_c: McpServerConfig) => undefined, remove: async () => undefined };
  const plugins = new ClaudePluginStore(join(data, "claude-plugins"), host);
  return { d: { plugins, workDir: join(data, "tmp"), home }, file, text, data };
}

test("secrets are masked, references to variables are not", () => {
  assert.equal(maskSecrets("run --api_key=abc123 now").secret, true);
  assert.ok(!maskSecrets("run --api_key=abc123 now").masked.includes("abc123"));
  assert.equal(maskSecrets("curl -H 'Authorization: Bearer abcdefghijklmnop12345'").secret, true);
  assert.equal(maskSecrets("echo ghp_abcdefghijklmnop1234").secret, true);
  assert.equal(maskSecrets("git clone https://user:pw1234@host/x").secret, true);
  assert.deepEqual(maskSecrets("TOKEN=$TOKEN ./go.sh"), { secret: false, masked: "TOKEN=$TOKEN ./go.sh" });
  assert.equal(maskSecrets("node check.js").secret, false);
});

test("the scan shows a masked preview, marks what cannot be imported and never reads other keys", async () => {
  const w = await world();
  const rows = await scanSettingsHooks(w.d);
  assert.equal(rows.length, 5, "the rows of the command hooks");
  const by = (event: string) => rows.find((r) => r.event === event)!;
  assert.deepEqual([by("PreToolUse").matcher, by("PreToolUse").timeoutSec, by("PreToolUse").supported, by("PreToolUse").secret], ["Bash", 5, true, false]);
  assert.equal(by("SubagentStop").supported, false);
  assert.equal(by("PostToolUse").secret, true);
  assert.ok(!by("PostToolUse").preview.includes("abcdefghijklmnop12345"), "the secret never reaches the page");
  assert.ok(!JSON.stringify(rows).includes("should-never-be-read"));
  assert.ok(rows.every((r) => !r.have));
});

test("nothing is saved by a scan, and the settings file is never changed", async () => {
  const w = await world();
  await scanSettingsHooks(w.d);
  assert.equal((await w.d.plugins.list()).length, 0);
  const before = await stat(w.file);
  await importSettingsHooks(w.d, (await scanSettingsHooks(w.d)).filter((r) => r.event === "Notification").map((r) => r.id));
  assert.equal(await readFile(w.file, "utf8"), w.text);
  assert.equal((await stat(w.file)).mtimeMs, before.mtimeMs);
});

test("the import saves the chosen hooks as a plugin that needs approval, refuses secrets and unsupported events, and keeps earlier ones", async () => {
  const w = await world();
  const rows = await scanSettingsHooks(w.d);
  const id = (e: string) => rows.find((r) => r.event === e)!.id;
  const res = await importSettingsHooks(w.d, [id("PreToolUse"), id("PostToolUse"), id("SubagentStop"), "hook:nothere"]);
  const by = Object.fromEntries(res.map((r) => [r.id, r]));
  assert.equal(by[id("PreToolUse")]!.status, "partly");
  assert.match(by[id("PreToolUse")]!.why, /approve it on Connections/);
  assert.equal(by[id("PostToolUse")]!.status, "not");
  assert.match(by[id("PostToolUse")]!.why, /secret/);
  assert.match(by[id("SubagentStop")]!.why, /does not run the SubagentStop/);
  assert.match(by["hook:nothere"]!.why, /Not found/);
  const p = (await w.d.plugins.list()).find((x) => x.name === SETTINGS_HOOKS_PLUGIN)!;
  assert.equal(p.hooks, "needs-approval", "nothing runs before the user approves");
  assert.deepEqual(p.adds.hooks.map((h) => [h.event, h.matcher, h.command, h.timeoutMs]), [["PreToolUse", "Bash", "node check.js", 5000]]);
  // A second import adds to the first.
  await importSettingsHooks(w.d, [id("Notification")]);
  const again = (await w.d.plugins.list()).find((x) => x.name === SETTINGS_HOOKS_PLUGIN)!;
  assert.deepEqual(again.adds.hooks.map((h) => h.event).sort(), ["Notification", "PreToolUse"]);
  assert.ok((await scanSettingsHooks(w.d)).find((r) => r.event === "Notification")!.have);
  // The work folder is cleaned.
  await assert.rejects(stat(join(w.d.workDir, "claude-settings-hooks-import")));
});

test("no settings file, a broken one, or one without hooks gives an empty list", async () => {
  const none = await world("{ not json");
  assert.deepEqual(await scanSettingsHooks(none.d), []);
  const empty = await world({ permissions: {} });
  assert.deepEqual(await scanSettingsHooks(empty.d), []);
  assert.deepEqual(await importSettingsHooks(empty.d, ["hook:x"]), [{ id: "hook:x", status: "not", why: "Not found in the settings file any more." }]);
  const home = await mkdtemp(join(tmpdir(), "kesher-home-"));
  assert.deepEqual(await scanSettingsHooks({ ...empty.d, home }), []);
});

test("prompt hooks on PreToolUse, PostToolUse, UserPromptSubmit and Stop are imported as prompt hooks; on other events they are skipped", async () => {
  const w = await world({
    hooks: {
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "prompt", prompt: "Is $ARGUMENTS safe?", timeout: 10 }, { type: "prompt", prompt: "  " }] }],
      UserPromptSubmit: [{ hooks: [{ type: "prompt", prompt: "Allow this? token=abcdef123456" }] }],
      SessionStart: [{ hooks: [{ type: "prompt", prompt: "done?" }] }],
    },
  });
  const rows = await scanSettingsHooks(w.d);
  assert.deepEqual(rows.map((r) => [r.event, r.type]).sort(), [["PreToolUse", "prompt"], ["UserPromptSubmit", "prompt"]]);
  const pre = rows.find((r) => r.event === "PreToolUse")!;
  assert.equal(pre.timeoutSec, 10);
  assert.equal(rows.find((r) => r.event === "UserPromptSubmit")!.secret, true, "a secret in a prompt is masked and not imported");
  const res = await importSettingsHooks(w.d, rows.map((r) => r.id));
  assert.equal(res.find((r) => r.id === pre.id)!.status, "partly");
  const p = (await w.d.plugins.list()).find((x) => x.name === SETTINGS_HOOKS_PLUGIN)!;
  assert.deepEqual(p.adds.hooks.map((h) => [h.event, h.matcher, h.command, h.type, h.timeoutMs]), [["PreToolUse", "Bash", "Is $ARGUMENTS safe?", "prompt", 10000]]);
  assert.equal(p.hooks, "needs-approval");
  assert.ok((await scanSettingsHooks(w.d)).find((r) => r.id === pre.id)!.have, "found again after the import");
});

test("an agent hook in settings.json is imported as a question to the local model (no tools), like a prompt hook", async () => {
  const w = await world({ hooks: { Stop: [{ hooks: [{ type: "agent", prompt: "Did the tests pass?" }] }], SessionStart: [{ hooks: [{ type: "agent", prompt: "x" }] }] } });
  const rows = await scanSettingsHooks(w.d);
  assert.deepEqual(rows.map((r) => [r.event, r.type, r.preview]), [["Stop", "prompt", "Did the tests pass?"]]);
});
