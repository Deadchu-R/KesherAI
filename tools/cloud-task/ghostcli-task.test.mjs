import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BASE_URL, branchName, chat, checkTaskText, parseReply, runLoop, runTool, safePath, sameRelay } from "./ghostcli-task.mjs";

/** A made-up key, built here so no secret scanner takes this file for a leak. */
const KEY = "sk-" + "Zq7".repeat(12);

function checkout(t) {
  const root = mkdtempSync(join(tmpdir(), "gcli-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "-q"], { cwd: root });
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "a.ts"), "export const a = 1;\n");
  return root;
}

const sse = (text) => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);

test("the branch is always gcli/cloud-*", () => {
  assert.equal(branchName("fix-1"), "gcli/cloud-fix-1");
  assert.equal(branchName("gcli/cloud-fix-1"), "gcli/cloud-fix-1");
  for (const bad of ["", "main:main", "../main", "-f", "a b", "x/y", "a\nb", "$(id)"]) assert.throws(() => branchName(bad), bad);
});

test("the leak guard stops a task text with a secret, without repeating it", () => {
  checkTaskText("Fix the label in the settings page");
  assert.throws(() => checkTaskText(`use ${KEY} to test`), (e) => /Leak guard/.test(e.message) && !e.message.includes(KEY));
  assert.throws(() => checkTaskText("   "));
});

test("paths outside the checkout, .github, .git, .env, links and the script itself are refused", (t) => {
  const root = checkout(t);
  symlinkSync("/proc/self", join(root, "out"));
  for (const bad of ["../x", "/etc/passwd", "src/../../x", ".github/workflows/x.yml", ".GitHub/x", "src/.git/config", ".git./hooks/a", ".env", ".env.local", "out/environ", "tools/cloud-task/x.mjs", "a\nb", "."]) {
    assert.throws(() => safePath(root, bad), bad);
  }
  assert.equal(safePath(root, "./src/a.ts"), "src/a.ts");
});

test("the tools read and edit, and nothing runs a command", (t) => {
  const root = checkout(t);
  assert.match(runTool(root, { tool: "search", text: "const a" }), /src\/a\.ts:1/);
  runTool(root, { tool: "replace", path: "src/a.ts", old: "= 1", new: "= 2" });
  assert.equal(readFileSync(join(root, "src", "a.ts"), "utf8"), "export const a = 2;\n");
  runTool(root, { tool: "create", path: "src/b/c.ts", content: "x\n" });
  assert.throws(() => runTool(root, { tool: "create", path: "src/a.ts", content: "x" }));
  assert.throws(() => runTool(root, { tool: "replace", path: "src/a.ts", old: "= 2", new: "= [key hidden]" }), /placeholder/);
  assert.throws(() => runTool(root, { tool: "run", command: "id" }), /Unknown tool/);
});

test("the loop hides secrets from the model and prints no model text", async (t) => {
  const root = checkout(t);
  writeFileSync(join(root, "src", "k.ts"), `const k = "${KEY}";\n`);
  const replies = ['<think>x</think>{"tool":"read","path":"src/k.ts"}', "not json", '{"tool":"done"}'];
  const seen = [];
  const logs = [];
  const done = await runLoop(root, "task", async (m) => (seen.push(m.at(-1).content), replies.shift()), (l) => logs.push(l));
  assert.equal(done, true);
  assert.ok(seen[1].includes("[key hidden]") && !seen[1].includes(KEY));
  assert.deepEqual(logs, ["1: read src/k.ts"]);
  assert.equal(parseReply("hello"), undefined);
});

test("chat keeps the key on ghostcli.cloud only and retries a cut answer", async () => {
  const sent = [];
  let n = 0;
  const fetchImpl = async (url, init) => {
    sent.push([String(url), init.headers.authorization]);
    n++;
    if (n === 1) return new Response("data: {\"choices\":[{\"delta\":{\"content\":\"half\"}}]}\n\n");
    if (n === 2) return new Response(null, { status: 307, headers: { location: "https://us-server-1.ghostcli.cloud/v1/chat/completions" } });
    return sse("ok");
  };
  assert.equal(await chat([], { key: KEY, model: "m", fetchImpl, wait: async () => {} }), "ok");
  assert.equal(sent.at(-1)[0], "https://us-server-1.ghostcli.cloud/v1/chat/completions");
  assert.equal(sameRelay(new URL("https://ghostcli.cloud.evil.test/")), false);

  const away = async () => new Response(null, { status: 307, headers: { location: "https://evil.test/" } });
  await assert.rejects(chat([], { key: KEY, model: "m", fetchImpl: away, wait: async () => {} }), /outside ghostcli\.cloud/);
  const refused = async () => new Response(`bad ${KEY}`, { status: 401 });
  await assert.rejects(chat([], { key: KEY, model: "m", fetchImpl: refused }), (e) => /refused the key/.test(e.message) && !e.message.includes(KEY));
  let calls = 0;
  const blocked = async () => (calls++, new Response("IP not authorized", { status: 403 }));
  await assert.rejects(chat([], { key: KEY, model: "m", fetchImpl: blocked }), /not approved/);
  assert.equal(calls, 1);
});

test("the address is the app's own and the workflow runs by hand only", () => {
  assert.ok(readFileSync("packages/providers/src/presets.ts", "utf8").includes(`baseUrl: "${BASE_URL}"`));
  const yml = readFileSync(".github/workflows/ghostcli-task.yml", "utf8");
  assert.deepEqual([...yml.slice(yml.indexOf("\non:"), yml.indexOf("\npermissions:")).matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]), ["workflow_dispatch"]);
  assert.match(yml, /^concurrency:\n {2}group: ghostcli-key$/m);
  assert.match(yml, /if: .*vars\.GHOSTCLI_PC_OFF == 'true'$/m);
  // No input and no secret inside a shell line.
  for (const block of yml.split(/^\s+run: /m).slice(1)) assert.doesNotMatch(block.split(/^\s+env:/m)[0], /\$\{\{/);
});
