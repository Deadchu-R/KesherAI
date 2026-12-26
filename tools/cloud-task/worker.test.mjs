import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { github } from "./github.mjs";
import { RUNS_ON_PUSH, runOnce } from "./worker.mjs";

/** Made-up secrets, built here so no secret scanner takes this file for a leak. */
const KEY = "sk-" + "Zq7".repeat(12);
const TOKEN = "fake-token";

const sh = (cwd, ...args) => execFileSync("git", args, { cwd, encoding: "utf8" });

/** A bare repository standing in for GitHub, with one commit on main, and the worker's state folder. */
function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "gcliw-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, "remote.git");
  const seed = join(root, "seed");
  mkdirSync(seed);
  sh(root, "init", "-q", "--bare", "-b", "main", remote);
  sh(seed, "init", "-q", "-b", "main");
  writeFileSync(join(seed, "a.txt"), "one\n");
  sh(seed, "add", "-A");
  sh(seed, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "seed");
  sh(seed, "push", "-q", remote, "main");
  const state = join(root, "state");
  mkdirSync(state);
  const env = { GCLI_STATE_DIR: state, GHOSTCLI_ALLOWED: "yes", GHOSTCLI_API_KEY: KEY, GITHUB_TOKEN: TOKEN, GITHUB_REPO: "me/repo" };
  return { remote, state, env, url: `file://${remote}`, heads: () => sh(remote, "for-each-ref", "--format=%(refname:short)", "refs/heads").trim().split("\n") };
}

function fakeHub(task, { off = () => true } = {}) {
  const hub = { said: [], closed: [], pcIsOff: async () => off(), nextTask: async () => (hub.closed.length ? undefined : { number: 7, task }) };
  hub.comment = async (n, text) => hub.said.push(text);
  hub.close = async (n) => hub.closed.push(n);
  return hub;
}

/** A provider that answers with the given tool calls, one a turn. */
function fakeProvider(...calls) {
  const sent = [];
  const fetchImpl = async (url, init) => {
    sent.push(init.body);
    const content = JSON.stringify(calls.shift() ?? { tool: "done" });
    return new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  };
  return { sent, fetchImpl };
}

const quiet = { log: () => {}, wait: async () => {} };
const edit = { tool: "replace", path: "a.txt", old: "one", new: "two" };

test("a task ends as a new gcli/cloud-* branch and main does not move", async (t) => {
  const s = setup(t);
  const hub = fakeHub("Change one to two");
  const main = sh(s.remote, "rev-parse", "main");
  assert.equal(await runOnce(s.env, { ...quiet, hub, url: s.url, ...fakeProvider(edit) }), "done");
  assert.deepEqual(s.heads(), ["gcli/cloud-issue-7", "main"]);
  assert.equal(sh(s.remote, "show", "gcli/cloud-issue-7:a.txt"), "two\n");
  assert.equal(sh(s.remote, "rev-parse", "main"), main);
  assert.deepEqual(hub.closed, [7]);
  assert.match(hub.said[0], /gcli\/cloud-issue-7/);
  assert.equal(await runOnce(s.env, { ...quiet, hub, url: s.url }), "idle");
  // Run again (the issue was reopened): a second branch, never over the first.
  assert.equal(await runOnce(s.env, { ...quiet, hub: fakeHub("again"), url: s.url, ...fakeProvider(edit) }), "done");
  assert.ok(s.heads().includes("gcli/cloud-issue-7-2"));
});

test("nothing is sent without permission, with the PC on, or with a secret in the task", async (t) => {
  const s = setup(t);
  const p = fakeProvider(edit);
  assert.equal(await runOnce({ ...s.env, GHOSTCLI_ALLOWED: "" }, { ...quiet, hub: fakeHub("x"), ...p }), "not-allowed");
  const on = fakeHub("x", { off: () => false });
  assert.equal(await runOnce(s.env, { ...quiet, hub: on, ...p }), "pc-on");
  assert.deepEqual(on.closed, []);
  const leaky = fakeHub(`use ${KEY}`);
  assert.equal(await runOnce(s.env, { ...quiet, hub: leaky, url: s.url, ...p }), "failed");
  assert.match(leaky.said[0], /Leak guard/);
  assert.ok(!leaky.said[0].includes(KEY));
  assert.equal(p.sent.length, 0);
});

test("the switch stops a running task and nothing is pushed", async (t) => {
  const s = setup(t);
  let asked = 0;
  const hub = fakeHub("x", { off: () => ++asked <= 2 });
  const p = fakeProvider(edit);
  assert.equal(await runOnce(s.env, { ...quiet, hub, url: s.url, ...p }), "failed");
  assert.equal(p.sent.length, 1);
  assert.match(hub.said[0], /^Stopped: GHOSTCLI_PC_OFF/);
  assert.deepEqual(s.heads(), ["main"]);
});

test("a 403 stops the worker until the owner deletes the mark", async (t) => {
  const s = setup(t);
  let calls = 0;
  const fetchImpl = async () => (calls++, new Response("IP not authorized", { status: 403 }));
  const hub = fakeHub("x");
  assert.equal(await runOnce(s.env, { ...quiet, hub, url: s.url, fetchImpl }), "failed");
  assert.match(hub.said[0], /403/);
  assert.ok(existsSync(join(s.state, "blocked")));
  assert.equal(await runOnce(s.env, { ...quiet, hub: fakeHub("y"), url: s.url, fetchImpl }), "blocked");
  assert.equal(calls, 1);
});

test("a change that GitHub would run on push, or one with a secret, is not pushed", async (t) => {
  const s = setup(t);
  for (const call of [
    { tool: "create", path: "tools/kesher-disk-scan/build.rs", content: "fn main() {}\n" },
    { tool: "create", path: "k.txt", content: `${KEY}\n` },
  ]) {
    const hub = fakeHub("x");
    assert.equal(await runOnce(s.env, { ...quiet, hub, url: s.url, ...fakeProvider(call) }), "failed");
    assert.ok(!hub.said[0].includes(KEY));
  }
  assert.deepEqual(s.heads(), ["main"]);
});

test("every workflow that a push to a gcli branch starts has its folders closed", () => {
  for (const file of readdirSync(".github/workflows")) {
    const yml = readFileSync(join(".github/workflows", file), "utf8").replace(/\r/g, "");
    const push = /^ {2}push:\n((?: {4}.*\n| *#.*\n|\n)*)/m.exec(yml.slice(yml.search(/^on:/m)))?.[1];
    if (push === undefined || /^ {4}(branches|tags):/m.test(push)) continue;
    const paths = [...push.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
    assert.ok(paths.length, `${file} runs on every push`);
    for (const p of paths) assert.ok(RUNS_ON_PUSH.some((closed) => p.startsWith(closed)), `${file}: ${p}`);
  }
});

test("only the owner's own words are a task", async () => {
  const me = { id: 1, login: "me", type: "User" };
  const issue = (number, extra) => ({ number, title: "gcli: do", user: { id: 1 }, ...extra });
  const issues = [
    issue(1, { user: { id: 2 } }),
    issue(2, { title: "a normal issue" }),
    issue(3, { performed_via_github_app: { id: 9 } }),
    issue(4, { pull_request: {} }),
    issue(5),
    issue(6),
  ];
  const full = (editor) => ({ body: "the task", author: { login: "me" }, editor, userContentEdits: { totalCount: editor ? 1 : 0, nodes: editor ? [{ editor }] : [] } });
  const seen = [];
  const fetchImpl = async (url, init) => {
    assert.equal(init.headers.authorization, `Bearer ${TOKEN}`);
    if (url.endsWith("/graphql")) {
      const { number } = JSON.parse(init.body).variables;
      seen.push(number);
      return Response.json({ data: { repository: { issue: full(number === 5 ? { login: "someone" } : null) } } });
    }
    if (url.includes("/issues?")) return Response.json(issues);
    if (url.includes("/variables/")) return new Response("", { status: 404 });
    return Response.json({ owner: me });
  };
  const hub = github("me/repo", TOKEN, fetchImpl);
  assert.deepEqual(await hub.nextTask(), { number: 6, task: "the task" });
  assert.deepEqual(seen, [5, 6]);
  assert.equal(await hub.pcIsOff(), false);
});
