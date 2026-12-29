import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentMessage } from "@kesher/shared";
import { codeFolderKey } from "./code-consent.js";
import { guardMessages, isPrivacySkip, refreshPublished, setPrivacyGuard } from "./privacy-guard.js";
import { PublishedFiles, githubSlug, githubTip, type RemoteTip } from "./published-files.js";

// Built from parts, so no scanner mistakes this test file for a real value.
const password = ["Zq9", "vT3", "kLm8"].join("");
const other = ["Wp4", "nR7", "cHx2"].join("");
const line = (value: string) => `const password = "${value}";`;
const MODEL = "opencode-go/big-pickle-contributor-free";

let root: string;
let repo: string;
let origin: string;
let on = true;
let reachable = true;
let files: PublishedFiles;

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "core.autocrlf=false", ...args], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const put = (folder: string, path: string, text: string) => {
  mkdirSync(join(folder, path, ".."), { recursive: true });
  writeFileSync(join(folder, path), text);
};
const tip = async (): Promise<RemoteTip> => {
  if (!reachable) throw new Error("offline");
  return { branch: "main", sha: git(origin, "rev-parse", "main").trim() };
};

before(async () => {
  root = mkdtempSync(join(tmpdir(), "kesher-pub-"));
  origin = join(root, "origin.git");
  repo = join(root, "repo");
  git(root, "init", "--quiet", "--bare", "-b", "main", origin);
  git(root, "clone", "--quiet", origin, repo);
  git(repo, "checkout", "-q", "-b", "main");
  put(repo, "tests/a.test.ts", `${line(password)}\n`);
  put(repo, "tests/key.test.ts", `-----BEGIN ${"PRIVATE"} KEY-----\nabc\n-----END ${"PRIVATE"} KEY-----\n`);
  put(repo, "src/app.ts", `${line(password)}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "push", "-q", "origin", "main");
  files = new PublishedFiles({ projects: () => (on ? { [codeFolderKey(repo)]: "owner/name" } : {}), tip });
  setPrivacyGuard(() => ({ mode: "ask", neverSend: [], published: files }));
  await refreshPublished();
});

after(() => {
  setPrivacyGuard(undefined);
  rmSync(root, { recursive: true, force: true });
});

/** A run that read `path` with `tool` and got `content`; true when the guard stopped it. */
function stops(path: string, content = `    1  ${line(password)}`, o: { folder?: string; tool?: string } = {}): boolean {
  const messages: AgentMessage[] = [
    { role: "assistant", content: "", toolCalls: [{ id: "1", name: o.tool ?? "read_file", arguments: { path } }] },
    { role: "tool", toolCallId: "1", content },
  ];
  try {
    const r = guardMessages(MODEL, messages, { unattended: true, workFolder: o.folder ?? repo });
    assert.ok(!JSON.stringify(r.messages).includes(password), "hidden from the provider either way");
    assert.ok(r.hidden > 0);
    return false;
  } catch (e) {
    assert.ok(isPrivacySkip((e as Error).message), (e as Error).message);
    return true;
  }
}

test("a published, unchanged test file does not stop the run; its value is still hidden", () => {
  assert.equal(stops("tests/a.test.ts"), false);
  assert.equal(stops(join(repo, "tests/a.test.ts")), false);
  assert.equal(stops(".", `tests/a.test.ts:1: ${line(password)}`, { tool: "search" }), false);
});

test("everything else stops as before", () => {
  assert.equal(stops("src/app.ts"), true, "not a test path");
  assert.equal(stops("tests/a.test.ts", `    1  ${line(other)}`), true, "a value the public file does not hold");
  assert.equal(stops("tests/a.test.ts", line(password), { tool: "run_command" }), true, "command output");
  assert.equal(stops(".", `tests/a.test.ts:1: ${line(password)}\nsrc/app.ts:1: ${line(password)}`, { tool: "search" }), true);
  assert.equal(stops("../repo/tests/a.test.ts"), true, "a path with ..");
  assert.equal(stops("tests/key.test.ts", `-----BEGIN ${"PRIVATE"} KEY-----\nabc\n-----END ${"PRIVATE"} KEY-----`), true, "a private key");
});

test("a modified, new, renamed or linked file stops", () => {
  const file = join(repo, "tests/a.test.ts");
  put(repo, "tests/new.test.ts", `${line(password)}\n`);
  assert.equal(stops("tests/new.test.ts"), true, "new");
  writeFileSync(file, `${line(password)}\n// edited\n`);
  assert.equal(stops("tests/a.test.ts"), true, "modified");
  writeFileSync(file, `${line(password)}\n`);
  renameSync(file, join(repo, "tests/moved.test.ts"));
  assert.equal(stops("tests/moved.test.ts"), true, "renamed");
  symlinkSync(join(repo, "tests/moved.test.ts"), file);
  assert.equal(stops("tests/a.test.ts"), true, "a symlink to the same bytes");
  rmSync(file);
  renameSync(join(repo, "tests/moved.test.ts"), file);
  renameSync(join(repo, "tests"), join(repo, "real"));
  symlinkSync(join(repo, "real"), join(repo, "tests"));
  assert.equal(stops("tests/a.test.ts"), true, "a linked folder");
  rmSync(join(repo, "tests"));
  renameSync(join(repo, "real"), join(repo, "tests"));
  assert.equal(stops("tests/a.test.ts"), false);
});

test("an earlier read stays allowed after the agent edits the file; a new read does not", () => {
  const call = { id: "9", name: "read_file", arguments: { path: "tests/a.test.ts" } };
  const messages: AgentMessage[] = [{ role: "assistant", content: "", toolCalls: [call] }, { role: "tool", toolCallId: "9", content: line(password) }];
  const run = () => guardMessages(MODEL, messages, { unattended: true, workFolder: repo });
  run();
  writeFileSync(join(repo, "tests/a.test.ts"), `${line(password)}\n// edited\n`);
  assert.doesNotThrow(run);
  assert.equal(stops("tests/a.test.ts"), true);
  writeFileSync(join(repo, "tests/a.test.ts"), `${line(password)}\n`);
});

test("its worktree counts; another repository cannot claim the project", async () => {
  const wt = join(root, "wt");
  git(repo, "worktree", "add", "-q", "-b", "task", wt);
  await refreshPublished();
  assert.equal(stops("tests/a.test.ts", undefined, { folder: wt }), false);
  const clone = join(root, "clone");
  git(root, "clone", "--quiet", origin, clone);
  assert.equal(stops("tests/a.test.ts", undefined, { folder: clone }), true);
});

test("off, unreachable, unpublished or a forged tracking ref: stops", async () => {
  on = false;
  assert.equal(stops("tests/a.test.ts"), true, "switched off applies at once");
  on = true;
  const fresh = async () => {
    files = new PublishedFiles({ projects: () => ({ [codeFolderKey(repo)]: "owner/name" }), tip });
    await refreshPublished();
  };
  reachable = false;
  await fresh();
  assert.equal(stops("tests/a.test.ts"), true, "GitHub does not answer");
  reachable = true;
  put(repo, "tests/b.test.ts", `${line(password)}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "local only");
  await fresh();
  assert.equal(stops("tests/b.test.ts"), true, "committed, not pushed");
  git(repo, "update-ref", "refs/remotes/origin/main", "HEAD");
  await fresh();
  assert.equal(stops("tests/b.test.ts"), true, "a forged remote-tracking ref");
  git(repo, "push", "-q", "origin", "main");
  await fresh();
  assert.equal(stops("tests/b.test.ts"), false);
});

test("githubSlug and githubTip", async () => {
  for (const url of ["https://github.com/o/n.git", "git@github.com:o/n.git", "ssh://git@github.com/o/n", "https://github.com/o/n/"]) assert.equal(githubSlug(url), "o/n", url);
  for (const url of ["https://github.com.evil.test/o/n", "https://evil.test/github.com/o/n", "/srv/o/n.git", "https://github.com/o"]) assert.equal(githubSlug(url), undefined, url);
  const sha = "a".repeat(40);
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(`001e# service=git-upload-pack\n00000150${"b".repeat(40)} HEAD\0x symref=HEAD:refs/heads/main y\n003f${"c".repeat(40)} refs/heads/mainer\n003d${sha} refs/heads/main\n0000`)) as typeof fetch;
  try {
    assert.deepEqual(await githubTip("o/n"), { branch: "main", sha });
    globalThis.fetch = (async () => new Response("no", { status: 401 })) as typeof fetch;
    await assert.rejects(githubTip("o/n"), /401/);
  } finally {
    globalThis.fetch = real;
  }
});
