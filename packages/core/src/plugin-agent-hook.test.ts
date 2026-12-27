import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AGENT_HOOK_STEPS, agentLook, askAgentHook, isHiddenFromHook } from "./plugin-agent-hook.js";
import { HookRunner } from "./plugin-hooks.js";

async function project(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "kesher-agent-hook-"));
  await mkdir(join(root, "src"));
  await writeFile(join(root, "src", "a.ts"), "const x = 1;\n// TODO: finish\n");
  await writeFile(join(root, ".env"), "TODO=sk-secret\n");
  await writeFile(join(root, "credentials.json"), '{"TODO":1}');
  return root;
}

test("looks: list, read and search stay in the folder and skip files that hold keys", async () => {
  const root = await project();
  assert.equal(await agentLook(root, { action: "list", path: "." }), "src/");
  assert.match(await agentLook(root, { action: "read", path: "src/a.ts" }), /const x = 1/);
  assert.equal(await agentLook(root, { action: "search", query: "todo" }), "src/a.ts:2: // TODO: finish");
  for (const path of [".env", "credentials.json", "../", "/etc/passwd"]) {
    const out = await agentLook(root, { action: "read", path });
    assert.doesNotMatch(out, /sk-secret|root:/, path);
    assert.match(out, /not shown|outside|Could not look/i, path);
  }
  assert.ok(isHiddenFromHook(".git/config") && isHiddenFromHook("keys/server.pem") && !isHiddenFromHook("./src/a.ts"));
  // A link with a plain name to a hidden file is still the hidden file (links need rights on Windows).
  if (process.platform !== "win32") {
    await symlink(join(root, ".env"), join(root, "notes.txt"));
    assert.match(await agentLook(root, { action: "read", path: "notes.txt" }), /not shown/);
  }
});

test("the model looks, then gives its verdict; a model that only looks gives none", async () => {
  const root = await project();
  const seen: string[] = [];
  const answers = ['{"action":"search","query":"TODO"}', '{"action":"verdict","ok":false,"reason":"a TODO is left"}'];
  const out = await askAgentHook({ root, system: "s", user: "u", signal: AbortSignal.timeout(10_000), ask: async (_s, user) => (seen.push(user), answers[seen.length - 1]!) });
  assert.match(out, /a TODO is left/);
  assert.match(seen[1]!, /src\/a\.ts:2/);
  let asked = 0;
  assert.equal(await askAgentHook({ root, system: "s", user: "u", signal: AbortSignal.timeout(10_000), ask: async () => (asked++, '{"action":"list"}') }), "");
  assert.equal(asked, AGENT_HOOK_STEPS + 1);
});

test("an agent hook reads the chat's folder; a prompt hook does not", async () => {
  const root = await project();
  const users: string[] = [];
  const ask = () => async (_s: string, user: string) => (users.push(user), users.length === 1 ? '{"action":"read","path":"src/a.ts"}' : '{"action":"verdict","ok":false,"reason":"no"}');
  const base = { plugin: "p", root: "/p", event: "Stop", command: "done?", type: "prompt" as const, timeoutMs: 5000 };
  const v = await new HookRunner(() => [{ ...base, agent: true }], undefined, undefined, ask).fire("Stop", undefined, {}, { sessionId: "s", cwd: root });
  assert.equal(v.block, "[p] no");
  assert.match(users[1]!, /const x = 1/);
  users.length = 0;
  const plain = await new HookRunner(() => [base], undefined, undefined, ask).fire("Stop", undefined, {}, { sessionId: "s", cwd: root });
  assert.equal(plain.block, undefined, "its one answer asks to read, which is no verdict");
  assert.equal(users.length, 1);
});

test("hook tool calls: asked once, denied or unanswered ones do not run, undeclared ones are refused", async () => {
  const root = await project();
  const run = async (declared: string[], approve: (t: string, d: string, s: AbortSignal) => Promise<boolean>, signal = AbortSignal.timeout(10_000)) => {
    const users: string[] = [];
    const answers = ['{"action":"read","path":"src/a.ts"}', '{"action":"verdict","ok":true}'];
    await askAgentHook({ root, system: "s", user: "u", signal, gate: { declared, approve }, ask: async (_s, u) => (users.push(u), answers[users.length - 1]!) });
    return users[1]!;
  };
  const calls: string[] = [];
  assert.match(await run(["read"], async (t) => (calls.push(t), true)), /const x = 1/);
  assert.deepEqual(calls, ["read"]);
  const denied = await run(["read"], async () => false);
  assert.match(denied, /not approved/);
  assert.doesNotMatch(denied, /const x = 1/);
  const ctl = new AbortController();
  const none = await run(["read"], () => new Promise<boolean>(() => setTimeout(() => ctl.abort(), 20)), ctl.signal);
  assert.match(none, /not approved/);
  let asked = 0;
  const undeclared = await run(["list"], async () => (asked++, true));
  assert.match(undeclared, /did not declare/);
  assert.equal(asked, 0);
});
