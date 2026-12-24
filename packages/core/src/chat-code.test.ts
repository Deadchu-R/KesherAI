import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CODE_LIMITS } from "@kesher/shared";
import { buildChatCodeQueue, chatCodeEligible, chatCodeFiles, checkChatDiff, geminiChatRoom, type ChatCodeTask } from "./chat-code.js";
import { TaskInbox, type RunCmd } from "./inbox-runner.js";
import { TaskBoard } from "./task-board.js";
import { branchFor, pushAllowed, validBranchName } from "./task-inbox.js";

const task = (over: Partial<ChatCodeTask> = {}): ChatCodeTask => ({ id: "c-1", title: "Fix the label", goal: "Change the button label in the list.", status: "waiting", risk: "low", allowedPaths: ["apps/web/src/list.ts"], forbiddenPaths: [], maxFiles: 2, check: "pnpm -s lint", ...over });
const DIFF = "diff --git a/apps/web/src/list.ts b/apps/web/src/list.ts\n--- a/apps/web/src/list.ts\n+++ b/apps/web/src/list.ts\n@@ -1 +1 @@\n-export const label = \"a\";\n+export const label = \"b\";\n";

// ---- eligibility ----

test("eligible: a small low-risk code task that waits or is queued", () => {
  assert.deepEqual(chatCodeEligible(task()), { ok: true });
  assert.deepEqual(chatCodeEligible(task({ status: "queued" })), { ok: true });
  assert.deepEqual(chatCodeEligible(task({ kind: "code", size: "M" })), { ok: true });
});

test("not eligible: anything but low risk, big tasks, running or ended tasks, other kinds", () => {
  const why = (t: ChatCodeTask) => {
    const r = chatCodeEligible(t);
    return r.ok ? "ok" : r.why;
  };
  assert.match(why(task({ risk: "medium" })), /low-risk/);
  assert.match(why(task({ risk: "high" })), /low-risk/);
  assert.match(why(task({ maxFiles: CODE_LIMITS.maxFiles + 1 })), /more than 4 files/);
  assert.match(why(task({ size: "L" })), /M tasks|S\/M|tasks go/);
  for (const status of ["running", "done", "failed", "partial", "deferred-quota", "needs-approval", "declined", "skipped"]) assert.match(why(task({ status })), /not waiting/, status);
  assert.match(why(task({ kind: "research" })), /only code tasks/);
  assert.match(why(task({ kind: "design" })), /only code tasks/);
  assert.match(why(task({ allowedPaths: [] })), /no path limit/);
  assert.match(why(task({ chat: { tries: 2 } })), /twice/);
});

test("not eligible: secrets, auth, the hub, connectors, encryption, privacy, env files and unlimited paths", () => {
  const paths = ["packages/core/src/auth.ts", "apps/hub/src/hub.ts", "packages/core/src/gemini-connector.ts", "apps/hub/src/oauth.ts", "packages/shared/src/hub-protocol.ts", "packages/core/src/secrets.ts", "packages/core/src/privacy-guard.ts", ".env.local", ".github/workflows/ci.yml", "**", "*", "packages/core/src/crypto.ts", "packages/core/src/pairing.ts", "packages/core/src/hub-seal.ts"];
  for (const p of paths) assert.equal(chatCodeEligible(task({ allowedPaths: [p] })).ok, false, p);
  for (const goal of ["Rotate the API key", "Fix the login token check", "Change what the connector sends", "Hide private data in the list", "Encrypt the file", "Show the hub status"]) assert.equal(chatCodeEligible(task({ goal })).ok, false, goal);
  assert.equal(chatCodeEligible(task({ title: "תקן הצפנה" })).ok, false);
  assert.equal(chatCodeEligible(task({ goal: "הסתר מידע פרטי" })).ok, false);
});

// ---- the queue ----

const FILES = { existing: [{ path: "apps/web/src/list.ts", text: "export const label = \"a\";\n" }] };

test("the queue: eligible tasks with goal, done-when, allowed paths and the current file; the rules once; idle when none", async () => {
  const q = await buildChatCodeQueue({ tasks: [task({ acceptance: "The label reads b." }), task({ id: "c-2", risk: "medium" })], files: async () => FILES, sha: "abc123" });
  assert.deepEqual(q.codes.map((c) => c.id), ["c-1"]);
  assert.equal(q.codes[0]!.title, "KesherAI-C#c-1 Fix the label");
  const p = q.codes[0]!.prompt;
  assert.match(p, /Goal:\nChange the button label/);
  assert.match(p, /Done when:\nThe label reads b\./);
  assert.match(p, /Allowed paths[^\n]*apps\/web\/src\/list\.ts/);
  assert.match(p, /At most 2 files\./);
  assert.doesNotMatch(p, /New files you may add/, "list.ts exists: it is not a new file");
  assert.match(p, /----- FILE: apps\/web\/src\/list\.ts -----\nexport const label = "a";\n----- END FILE -----/);
  assert.match(p, /After applying your diff KesherAI runs: pnpm -s lint/);
  assert.match(q.ending, /ONE unified diff/);
  assert.deepEqual(await buildChatCodeQueue({ tasks: [task({ risk: "high" })], files: async () => FILES, sha: "x" }), { codes: [], ending: "" });
  assert.deepEqual(await buildChatCodeQueue({ tasks: [task()], files: async () => FILES, sha: "x", blocked: "off" }), { codes: [], ending: "" });
});

test("cap guard: the room is the cap minus what was taken in today, never below 0", () => {
  assert.equal(geminiChatRoom(60, 0), 60);
  assert.equal(geminiChatRoom(20, 18), 2);
  assert.equal(geminiChatRoom(20, 25), 0);
  assert.equal(geminiChatRoom(0, 0), 0);
});

test("cap guard: the outbox offers at most the room, held tasks first, nothing when no room is left", async () => {
  const tasks = ["c-1", "c-2", "c-3"].map((id) => task({ id }));
  tasks[2] = task({ id: "c-3", chat: { tries: 0, agent: "A" } });
  const one = await buildChatCodeQueue({ tasks, files: async () => FILES, sha: "x", room: 1 });
  assert.deepEqual(one.codes.map((c) => c.id), ["c-3"]);
  assert.equal((await buildChatCodeQueue({ tasks, files: async () => FILES, sha: "x", room: 2 })).codes.length, 2);
  assert.deepEqual(await buildChatCodeQueue({ tasks, files: async () => FILES, sha: "x", room: 0 }), { codes: [], ending: "" });
  assert.equal((await buildChatCodeQueue({ tasks, files: async () => FILES, sha: "x", room: 50 })).codes.length, Math.min(3, CODE_LIMITS.outboxItems));
});

test("the queue: held back for a file the agent cannot see, a privacy finding, a taken id; at most 3; a refused one comes back as -r2 with the reason", async () => {
  const tasks = ["c-1", "c-2", "c-3", "c-4"].map((id) => task({ id }));
  assert.equal((await buildChatCodeQueue({ tasks, files: async () => FILES, sha: "x" })).codes.length, CODE_LIMITS.outboxItems);
  assert.deepEqual((await buildChatCodeQueue({ tasks, files: async (t) => (t.id === "c-1" ? undefined : FILES), sha: "x" })).codes.map((c) => c.id), ["c-2", "c-3", "c-4"]);
  assert.deepEqual((await buildChatCodeQueue({ tasks: tasks.slice(0, 2), files: async () => FILES, sha: "x", leaks: (t) => t.includes("c-2:") })).codes.map((c) => c.id), ["c-1"]);
  assert.deepEqual((await buildChatCodeQueue({ tasks: tasks.slice(0, 2), files: async () => FILES, sha: "x", done: ["c-1"] })).codes.map((c) => c.id), ["c-2"]);
  const retry = await buildChatCodeQueue({ tasks: [task({ chat: { tries: 1, reason: "The diff does not apply to the current main." } })], files: async () => FILES, sha: "x" });
  assert.equal(retry.codes[0]!.id, "c-1-r2");
  assert.match(retry.codes[0]!.prompt, /Your last diff for this task was refused by KesherAI: The diff does not apply[\s\S]*last try/);
  assert.match(retry.codes[0]!.title, /^KesherAI-C#c-1-r2 /);
});

test("files shown: only those inside the allowed paths, text only, size-capped (a task whose files cannot be shown is not offered)", async () => {
  const tree = ["apps/web/src/list.ts", "apps/web/src/other.ts", "README.md", ".env"];
  const read = async (p: string) => (p === "apps/web/src/big.ts" ? "x".repeat(CODE_LIMITS.fileChars + 1) : `// ${p}\n`);
  assert.deepEqual((await chatCodeFiles({ allowedPaths: ["apps/web/src/list.ts"], forbiddenPaths: [] }, tree, read))?.existing.map((f) => f.path), ["apps/web/src/list.ts"]);
  assert.deepEqual((await chatCodeFiles({ allowedPaths: ["apps/web/src/**"], forbiddenPaths: ["apps/web/src/other.ts"] }, tree, read))?.existing.map((f) => f.path), ["apps/web/src/list.ts"]);
  assert.deepEqual((await chatCodeFiles({ allowedPaths: ["apps/web/src/new.ts"], forbiddenPaths: [] }, tree, read))?.existing, [], "a new file: nothing to show");
  assert.equal(await chatCodeFiles({ allowedPaths: ["apps/web/src/**"], forbiddenPaths: [] }, [...tree, "apps/web/src/big.ts"], read), undefined, "a file over the cap");
  assert.equal(await chatCodeFiles({ allowedPaths: ["a/**"], forbiddenPaths: [] }, Array.from({ length: 13 }, (_, i) => `a/f${i}.ts`), read), undefined, "too many files");
  assert.equal(await chatCodeFiles({ allowedPaths: ["a/**"], forbiddenPaths: [] }, ["a/f.ts"], async () => "bin\u0000ary"), undefined, "not text");
  assert.equal(await chatCodeFiles({ allowedPaths: ["a/**"], forbiddenPaths: [] }, ["a/f.ts"], async () => undefined), undefined, "unreadable");
  const six = Array.from({ length: 6 }, (_, i) => `a/f${i}.ts`);
  assert.equal(await chatCodeFiles({ allowedPaths: ["a/**"], forbiddenPaths: [] }, six, async () => "x".repeat(CODE_LIMITS.filesChars / 5)), undefined, "all files together over the cap");
});

// ---- the diff checks ----

test("diff checks: a clean diff passes; a forbidden path, a deletion outside, a security file, a version change and a secret in an added line are refused with the reason", () => {
  const t = task();
  const ok = checkChatDiff(DIFF, t);
  assert.ok(ok.ok);
  const no = (diff: string, re: RegExp, over: Partial<ChatCodeTask> = {}, me = {}) => {
    const r = checkChatDiff(diff, { ...t, ...over }, me);
    assert.ok(!r.ok && re.test(r.reason), r.ok ? "accepted" : r.reason);
  };
  no(DIFF.replace(/list\.ts/g, "other.ts"), /Outside the allowed paths \(apps\/web\/src\/list\.ts\): apps\/web\/src\/other\.ts/);
  no("diff --git a/apps/hub/src/hub.ts b/apps/hub/src/hub.ts\n--- a/apps/hub/src/hub.ts\n+++ b/apps/hub/src/hub.ts\n@@ -1 +1 @@\n-a\n+b\n", /Outside the allowed paths/);
  no("diff --git a/apps/web/src/gone.ts b/apps/web/src/gone.ts\ndeleted file mode 100644\n--- a/apps/web/src/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n", /Outside the allowed paths/);
  no(DIFF.replace(/apps\/web\/src\/list\.ts/g, "packages/core/src/auth.ts"), /security file/, { allowedPaths: ["packages/core/src/**"] });
  no("diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-  \"version\": \"1.0.0\",\n+  \"version\": \"1.0.1\",\n", /version/, { allowedPaths: ["package.json"] });
  no(DIFF.replace('"b"', '"ghp_abcdefghijklmnopqrstuvwxyz0123456789"'), /GitHub token/);
  no(DIFF.replace('"b"', '"jane.doe@acme-corp.io"'), /email address/);
  no(DIFF.replace('"b"', '"C:\\\\Users\\\\bob\\\\x"'), /personal path/);
  no(DIFF.replace('"b"', '"/home/bob/x"'), /personal path/);
  no(DIFF.replace('"b"', '"/srv/alex/x"'), /user name/, {}, { username: "alex" });
  no(DIFF + DIFF.replace("list.ts", "x.ts").replace("list.ts", "x.ts"), /allows at most 1 files|Outside|at most/, { maxFiles: 1 });
  const found = checkChatDiff(DIFF.replace('"b"', '"ghp_abcdefghijklmnopqrstuvwxyz0123456789"'), t);
  assert.ok(!found.ok && !found.reason.includes("ghp_abcdef"), "the found text is never shown back");
});

test("a deletion inside the allowed paths is allowed; a new file inside them too", () => {
  const t = task({ allowedPaths: ["apps/web/src/**"] });
  assert.ok(checkChatDiff("diff --git a/apps/web/src/gone.ts b/apps/web/src/gone.ts\ndeleted file mode 100644\n--- a/apps/web/src/gone.ts\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n", t).ok);
  assert.ok(checkChatDiff("diff --git a/apps/web/src/n.ts b/apps/web/src/n.ts\nnew file mode 100644\n--- /dev/null\n+++ b/apps/web/src/n.ts\n@@ -0,0 +1 @@\n+export const n = 1;\n", t).ok);
});

// ---- branch naming ----

test("branch: gem/<task-id>-<slug>, a valid pushable name, never main or the release branch", () => {
  assert.equal(branchFor({ id: "r-20261202-87", title: "Fix the label in the list!" }, "gemini-chat"), "gem/r-20261202-87-fix-the-label-in-the-list");
  assert.equal(branchFor({ id: "c-1", title: "תיקון" }, "gemini-chat"), "gem/c-1-task");
  assert.ok(validBranchName(`${branchFor({ id: "c-1", title: "Fix" }, "gemini-chat")}-r2`));
  assert.ok(pushAllowed("gem/c-1-fix"));
  assert.ok(pushAllowed("gem/c-1-fix-r2"));
  for (const bad of ["main", "release", "gem", "gem/", "gem/../main", "gem/a b", "gem/A", "gemx/a", "refs/heads/gem/a", "+gem/a", "gem/a:main"]) assert.equal(pushAllowed(bad), false, bad);
});

// ---- end to end in a real git repository: lease, diff, branch, checks, push; never main ----

const gitConfig = join(mkdtempSync(join(tmpdir(), "kesher-gitcfg-")), "gitconfig");
writeFileSync(gitConfig, "[user]\n\tname = Someone Real\n\temail = someone.real@example.com\n[init]\n\tdefaultBranch = main\n");
const git: RunCmd = async (cwd, args) => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", GIT_CONFIG_GLOBAL: gitConfig, GIT_CONFIG_NOSYSTEM: "1" } });
  return { code: r.status ?? -1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};
const sh = async (cwd: string, ...args: string[]) => {
  const r = await git(cwd, args);
  assert.equal(r.code, 0, `git ${args.join(" ")}: ${r.out}`);
  return r.out.trim();
};
const TASK = (id: string, over: Record<string, string> = {}) => {
  const f = { title: "Fix the label", executor: "antigravity", risk: "low", allowed_paths: "[apps/web/src/list.ts]", check: "git status", max_files: "2", ...over };
  return `---\nid: ${id}\n${Object.entries(f).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n\n## Goal\nChange the label in the list.\n\n## Acceptance\nThe label reads b.\n`;
};

async function chatInbox(tasks: Record<string, string>, settings: Record<string, unknown> = {}) {
  const root = mkdtempSync(join(tmpdir(), "kesher-chatcode-"));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  await sh(root, "init", "--quiet", "--bare", "-b", "main", origin);
  await sh(root, "clone", "--quiet", origin, repo);
  await sh(repo, "checkout", "-q", "-b", "main");
  mkdirSync(join(repo, "apps", "web", "src"), { recursive: true });
  writeFileSync(join(repo, "apps", "web", "src", "list.ts"), 'export const label = "a";\n');
  writeFileSync(join(repo, "AGENTS.md"), "rules\n");
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", "init");
  await sh(repo, "push", "-q", "origin", "main");
  const claude = join(root, "claude");
  await sh(root, "clone", "--quiet", origin, claude);
  await sh(claude, "checkout", "-q", "--orphan", "kesher-inbox");
  await sh(claude, "rm", "-rfq", ".");
  mkdirSync(join(claude, "tasks"), { recursive: true });
  for (const [id, text] of Object.entries(tasks)) writeFileSync(join(claude, "tasks", `${id}.md`), text);
  await sh(claude, "add", "-A");
  await sh(claude, "commit", "-q", "-m", "tasks");
  await sh(claude, "push", "-q", "origin", "kesher-inbox");
  const changed: number[] = [];
  const cfg: Record<string, unknown> = { enabled: true, repo, branch: "kesher-inbox", dailyCap: 2, ...settings };
  /** A git command (its first word) that throws, for a test of a run cut off. */
  const broken: { git?: string } = {};
  /** Another writer on the same queue file (when `make` is called again). */
  const make = () => new TaskInbox({
    settings: () => cfg,
    file: join(root, "inbox.json"),
    git: (cwd, args) => (args[0] === broken.git ? Promise.reject(new Error("git went away")) : git(cwd, args)),
    run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
    startAgent: () => Promise.reject(new Error("no agent in this test")),
    board: new TaskBoard(join(root, "board.json")),
    notify: () => undefined,
    asksClosed: () => undefined,
    busy: async () => ({ free: true, reasons: [] }),
    me: { username: "someone", home: join(root, "home", "someone") },
    chatCodeChanged: () => void changed.push(Date.now()),
  });
  const inbox = make();
  const leased = (id: string, agent = "E") => inbox.chatCodeLeases([{ event: "leased", queue: "code", agent, id, at: Date.now() }]);
  return { root, origin, repo, inbox, make, broken, cfg, changed, leased };
}
const queue = (inbox: TaskInbox) => inbox.chatCodeQueue({ done: [], leaks: () => false });

test("end to end: queue, lease, a clean diff lands on gem/<id>-<slug> with its checks and is pushed; main and the release branch stay as they were", async () => {
  const { origin, repo, inbox, changed, leased } = await chatInbox({ "c-20261202-01": TASK("c-20261202-01") });
  await inbox.sync();
  const mainBefore = await sh(origin, "rev-parse", "main");
  const q = await queue(inbox);
  assert.deepEqual(q.codes.map((c) => c.id), ["c-20261202-01"]);
  assert.match(q.codes[0]!.prompt, /----- FILE: apps\/web\/src\/list\.ts -----\nexport const label = "a";\n/);
  await leased("c-20261202-01");
  let t = await inbox.task("c-20261202-01");
  assert.equal(t.runBy, "gemini-chat");
  assert.equal(t.status, "waiting");
  assert.equal(t.branch, "gem/c-20261202-01-fix-the-label");
  assert.equal(t.chat?.agent, "E");
  await inbox.chatCodeSubmit({ taskId: "c-20261202-01", agent: "E", diff: DIFF });
  t = await inbox.task("c-20261202-01");
  assert.equal(t.status, "done", t.note);
  assert.equal(t.runBy, "gemini-chat");
  assert.equal(t.branch, "gem/c-20261202-01-fix-the-label");
  assert.equal(t.pushed, true);
  assert.equal(t.modelUsed, "Gemini chat E");
  assert.deepEqual(t.files, [{ path: "apps/web/src/list.ts", added: 1, removed: 1 }]);
  assert.ok(t.checks?.every((c) => c.ok), JSON.stringify(t.checks));
  assert.equal(await sh(origin, "show", "gem/c-20261202-01-fix-the-label:apps/web/src/list.ts"), 'export const label = "b";');
  assert.equal(await sh(origin, "rev-parse", "main"), mainBefore, "main is never touched");
  assert.equal((await git(origin, ["rev-parse", "--verify", "--quiet", "release"])).code, 1, "no release branch appears");
  assert.equal(await sh(repo, "show", "origin/main:apps/web/src/list.ts").catch(() => ""), 'export const label = "a";');
  assert.ok(changed.length >= 2, "the outbox is published again when the task changes");
  assert.equal((await queue(inbox)).codes.length, 0, "a done task is not offered again");
  const st = (await inbox.state()).geminiChat;
  assert.equal(st?.used, 1);
});

test("two writers given one diff: it is applied once, counted once and nothing fails", async () => {
  const { origin, inbox, make, leased } = await chatInbox({ "c-20261202-07": TASK("c-20261202-07") });
  await inbox.sync();
  await leased("c-20261202-07");
  const other = make();
  await other.task("c-20261202-07");
  const diff = { taskId: "c-20261202-07", agent: "E", diff: DIFF };
  await Promise.all([inbox.chatCodeSubmit(diff), other.chatCodeSubmit(diff)]);
  const t = await make().task("c-20261202-07");
  assert.equal(t.status, "done", t.note);
  assert.equal((await make().state()).geminiChat?.used, 1);
  assert.equal((await git(origin, ["branch", "--list", "gem/*"])).out.trim(), "gem/c-20261202-07-fix-the-label");
});

test("a diff whose apply throws leaves the task as it was, not counted and not stuck running", async () => {
  const { inbox, make, broken, leased } = await chatInbox({ "c-20261202-08": TASK("c-20261202-08") });
  await inbox.sync();
  await leased("c-20261202-08");
  broken.git = "apply";
  await assert.rejects(inbox.chatCodeSubmit({ taskId: "c-20261202-08", agent: "E", diff: DIFF }));
  const t = await make().task("c-20261202-08");
  assert.deepEqual([t.status, t.runBy, t.chat?.tries], ["waiting", "gemini-chat", 0]);
  assert.equal((await make().state()).geminiChat?.used, 0);
});

test("end to end: a diff outside the allowed paths is refused with the exact reason, offered once more as <id>-r2, and a second refusal fails the task", async () => {
  const { inbox, leased, origin } = await chatInbox({ "c-20261202-02": TASK("c-20261202-02") });
  await inbox.sync();
  await leased("c-20261202-02");
  await inbox.chatCodeSubmit({ taskId: "c-20261202-02", agent: "E", diff: DIFF.replace(/list\.ts/g, "other.ts") });
  let t = await inbox.task("c-20261202-02");
  assert.equal(t.status, "waiting");
  assert.equal(t.chat?.tries, 1);
  assert.match(t.chat?.reason ?? "", /Outside the allowed paths \(apps\/web\/src\/list\.ts\): apps\/web\/src\/other\.ts/);
  const q = await queue(inbox);
  assert.deepEqual(q.codes.map((c) => c.id), ["c-20261202-02-r2"]);
  assert.match(q.codes[0]!.prompt, /refused by KesherAI: Outside the allowed paths/);
  await leased("c-20261202-02-r2");
  await inbox.chatCodeSubmit({ taskId: "c-20261202-02-r2", agent: "E", diff: DIFF.replace('"b"', '"AKIAABCDEFGHIJKLMNOP"') });
  t = await inbox.task("c-20261202-02");
  assert.equal(t.status, "failed");
  assert.match(t.note ?? "", /refused twice/);
  assert.equal((await queue(inbox)).codes.length, 0);
  assert.equal((await git(origin, ["branch", "--list", "gem/*"])).out.trim(), "", "nothing was pushed");
});

test("end to end: a diff that does not apply to main is refused with git's reason; no branch is left behind", async () => {
  const { inbox, leased, origin, repo } = await chatInbox({ "c-20261202-03": TASK("c-20261202-03") });
  await inbox.sync();
  await leased("c-20261202-03");
  await inbox.chatCodeSubmit({ taskId: "c-20261202-03", agent: "E", diff: DIFF.replace('-export const label = "a";', '-export const label = "zzz";') });
  const t = await inbox.task("c-20261202-03");
  assert.equal(t.status, "waiting");
  assert.match(t.chat?.reason ?? "", /does not apply to the current main/);
  assert.equal(t.chat?.reason?.includes(repo), false, "no path of this computer in the reason");
  assert.equal((await git(origin, ["branch", "--list", "gem/*"])).out.trim(), "");
  assert.equal((await git(repo, ["branch", "--list", "gem/*"])).out.trim(), "", "the empty local branch went with its folder");
});

test("end to end: failing checks give the one more try with the failing check as the reason", async () => {
  const { inbox, leased, origin } = await chatInbox({ "c-20261202-04": TASK("c-20261202-04", { check: "git log --nonexistent-flag" }) });
  await inbox.sync();
  await leased("c-20261202-04");
  await inbox.chatCodeSubmit({ taskId: "c-20261202-04", agent: "E", diff: DIFF });
  const t = await inbox.task("c-20261202-04");
  // A check that cannot pass: the diff applied cleanly but the task's check failed, so the agent is told which.
  assert.equal(t.status, "waiting", t.note);
  assert.equal(t.chat?.tries, 1);
  assert.match(t.chat?.reason ?? "", /Applied cleanly, but the checks failed/);
  assert.match((await queue(inbox)).codes[0]?.id ?? "", /-r2$/);
  assert.ok((await git(origin, ["branch", "--list", "gem/*"])).out.includes("gem/c-20261202-04"), "the failed attempt's branch is pushed for review, never merged");
});

test("the switch and the daily cap: off or full means nothing is offered and a late diff is not applied; an expired lease gives the task back", async () => {
  const { inbox, cfg, leased } = await chatInbox({ "c-20261202-05": TASK("c-20261202-05"), "c-20261202-06": TASK("c-20261202-06") });
  await inbox.sync();
  assert.equal((await queue(inbox)).codes.length, 2);
  cfg.geminiChat = { enabled: false };
  assert.equal((await queue(inbox)).codes.length, 0, "off");
  await leased("c-20261202-05");
  await inbox.chatCodeSubmit({ taskId: "c-20261202-05", agent: "E", diff: DIFF });
  let t = await inbox.task("c-20261202-05");
  assert.notEqual(t.status, "done", "off: the late diff is not applied");
  assert.match(t.note ?? "", /Gemini chat is off/);
  assert.notEqual(t.runBy, "gemini-chat", "and the task is back with its executor");
  cfg.geminiChat = { enabled: true, dailyCap: 1 };
  await leased("c-20261202-06");
  await inbox.chatCodeSubmit({ taskId: "c-20261202-06", agent: "E", diff: DIFF });
  assert.equal((await inbox.task("c-20261202-06")).status, "done");
  assert.equal((await queue(inbox)).codes.length, 0, "the cap of 1 is reached");
  // A lease that ran out gives the task back to the executor it had.
  cfg.geminiChat = { enabled: true, dailyCap: 20 };
  await leased("c-20261202-05");
  t = await inbox.task("c-20261202-05");
  assert.equal(t.runBy, "gemini-chat");
  await inbox.chatCodeLeases([{ event: "expired", queue: "code", agent: "E", id: "c-20261202-05", at: Date.now() }]);
  t = await inbox.task("c-20261202-05");
  assert.equal(t.runBy, "antigravity");
  assert.equal(t.status, "waiting");
});

test("a task already running, taken by someone else or not low-risk is never held or applied", async () => {
  const { inbox, leased } = await chatInbox({ "c-20261202-07": TASK("c-20261202-07", { risk: "medium" }) });
  await inbox.sync();
  assert.equal((await queue(inbox)).codes.length, 0);
  await leased("c-20261202-07");
  assert.notEqual((await inbox.task("c-20261202-07")).runBy, "gemini-chat", "a lease event does not hold a task that is not eligible");
  await inbox.chatCodeSubmit({ taskId: "c-20261202-07", agent: "E", diff: DIFF });
  const t = await inbox.task("c-20261202-07");
  assert.notEqual(t.status, "done", "and a diff for it is never applied");
  assert.match(t.note ?? "", /not one a chat agent may do \(only low-risk tasks/);
});
