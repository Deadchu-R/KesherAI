/**
 * CP5.1 (docs/RUST_TASKS.md): a recording of a code chat's worktree (made, what it holds, removed) and of its folder
 * checkpoints (taken, restored, forgotten) as the TypeScript does them today, with the real git in a new temporary
 * folder. Made-up files only.
 *
 * Writes `chat-worktree.jsonl`, one line per part (`worktree`, `checkpoints`);
 * `packages/core/src/chat-worktree.scenarios.test.ts` holds it to the TypeScript. Paths are relative, commit ids are
 * left out.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/chat-worktree.ts`.
 *
 * Host calls (what a port of this part must be given): git, files, the clock and the free space of the drive.
 */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { promisify } from "node:util";
import { Checkpoints } from "../../../packages/core/src/checkpoints.js";
import { createSessionWorktree, removeSessionWorktree, type SessionWorktree, worktreeWork } from "../../../packages/core/src/session-worktrees.js";
import { writeGolden } from "../golden.mjs";

const root = await realpath(await mkdtemp(join(tmpdir(), "chat-worktree-")));
await writeFile(join(root, "gitconfig"), "");
Object.assign(process.env, { GIT_CONFIG_GLOBAL: join(root, "gitconfig"), GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Example", GIT_AUTHOR_EMAIL: "example@example.invalid", GIT_COMMITTER_NAME: "Example", GIT_COMMITTER_EMAIL: "example@example.invalid" });

const git = async (cwd: string, args: string[]) =>
  (await promisify(execFile)("git", args, { cwd }).catch((e: Error & { stderr?: string }) => Promise.reject(new Error(e.stderr || e.message)))).stdout;
const rel = (p: string) => relative(root, p).replaceAll("\\", "/");
const put = async (dir: string, files: Record<string, string>) => {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true });
    await writeFile(join(dir, name), text);
  }
};
/** Every file under a folder, but git's own, with its text. */
async function files(dir: string, at = ""): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const d of (await readdir(join(dir, at), { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const name = at ? `${at}/${d.name}` : d.name;
    if (d.name === ".git" || d.name === ".kesher") continue;
    if (d.isDirectory()) Object.assign(out, await files(dir, name));
    else out[name] = await readFile(join(dir, name), "utf8");
  }
  return out;
}
const said = async (run: () => Promise<unknown>) => run().then(() => "", (e: Error) => e.message.split("(git:")[0]!.trim());

async function worktree(): Promise<unknown[]> {
  const steps: unknown[] = [];
  const step = (why: string, got: Record<string, unknown>) => void steps.push({ why, ...got });
  const plain = join(root, "plain");
  await mkdir(plain);
  process.env.GIT_CEILING_DIRECTORIES = root;
  step("not a git folder", { error: await said(() => createSessionWorktree(plain, "one", git)) });
  const repo = join(root, "project");
  await mkdir(repo);
  await git(repo, ["init", "--quiet", "-b", "main"]);
  step("a bad name", { error: await said(() => createSessionWorktree(repo, "Bad Name", git)) });
  step("no commit yet", { error: await said(() => createSessionWorktree(repo, "one", git)) });
  await put(repo, { ".gitignore": ".env\nsecrets/\n*.local\nbuild/\n", ".worktreeinclude": "# brought along\n.env\n*.local\nsecrets/key.txt\n!skip.local\n", "a.txt": "a\n" });
  await git(repo, ["add", "-A"]);
  await git(repo, ["commit", "--quiet", "-m", "first"]);
  await put(repo, { ".env": "K=1\n", "config/my.local": "mine\n", "skip.local": "no\n", "secrets/key.txt": "made up\n", "build/out.bin": "x\n" });

  const look = async (why: string, wt: SessionWorktree) => step(why, await worktreeWork(wt, git));
  const gone = async (why: string, wt: SessionWorktree, force: boolean) => {
    const removed = await removeSessionWorktree(wt, git, force);
    const branch = (await git(repo, ["branch", "--list", wt.branch])).trim() !== "";
    step(why, { removed, folder: existsSync(wt.path), branch });
  };
  const one = await createSessionWorktree(repo, "one", git);
  step("made", { path: rel(one.path), branch: one.branch, files: await files(one.path), status: await git(repo, ["status", "--porcelain"]), exclude: (await readFile(join(repo, ".git", "info", "exclude"), "utf8")).split("\n").filter((l) => l.includes("kesher")) });
  await look("nothing to lose", one);
  await put(one.path, { "a.txt": "changed\n", "new.txt": "new\n" });
  await look("changed files", one);
  await gone("kept for its changes", one, false);
  await git(one.path, ["add", "-A"]);
  await git(one.path, ["commit", "--quiet", "-m", "work"]);
  await look("a commit", one);
  await gone("kept for its commit", one, false);
  await gone("forced", one, true);

  const two = await createSessionWorktree(repo, "two", git, { copyIncluded: false });
  step("made without the included files", { files: await files(two.path) });
  await gone("a clean one goes", two, false);

  await mkdir(join(repo, ".kesher", "worktrees", "three"), { recursive: true });
  await writeFile(join(repo, ".kesher", "worktrees", "three", "kept.txt"), "left by an earlier run\n");
  const three = await createSessionWorktree(repo, "three", git, { copyIncluded: false });
  step("the name's folder is taken", { path: rel(three.path), branch: three.branch, left: existsSync(join(repo, ".kesher", "worktrees", "three", "kept.txt")) });
  await rm(three.path, { recursive: true, force: true });
  await look("the folder is gone", three);
  await gone("a gone one goes", three, false);
  return steps;
}

async function checkpoints(): Promise<unknown[]> {
  const steps: unknown[] = [];
  const work = join(root, "work");
  await mkdir(work);
  let now = 1_700_000_000_000;
  let free = 1e15;
  const store = new Checkpoints(join(root, "checkpoints"), { minGapMs: 5000, bigFileBytes: 100, freeBytes: async () => free, now: () => now });
  const ids: string[] = [];
  const take = async (why: string, key = "chat", label = why) => {
    now += 10_000;
    const cp = await store.snapshot(key, work, label);
    if (cp && !ids.includes(cp.id)) ids.push(cp.id);
    steps.push({ why, taken: cp ? { n: ids.indexOf(cp.id), label: cp.label, files: cp.files } : null });
    return cp;
  };
  await put(work, { "a.txt": "a\n", "sub/b.txt": "b\n", "node_modules/m.js": "m\n", "big.bin": "x".repeat(200) });
  const first = (await take("first"))!;
  await take("nothing changed");
  await put(work, { "a.txt": "A\n", "c.txt": "c\n" });
  await rm(join(work, "sub", "b.txt"));
  const second = (await take("second"))!;
  now -= 9_000;
  await take("a moment later");
  await put(work, { "node_modules/m.js": "changed\n", "big.bin": "y".repeat(200), "a.txt": "by hand\n" });
  now += 10_000;
  const before = await store.restore("chat", work, first.id);
  steps.push({ why: "restored to the first", label: before!.label, files: await files(work) });
  now += 10_000;
  await store.restore("chat", work, before!.id);
  steps.push({ why: "and back", files: await files(work) });
  steps.push({ why: "unknown", error: await said(() => store.restore("chat", work, "f".repeat(40))) });
  steps.push({ why: "another chat's", error: await said(() => store.restore("other", work, second.id)) });
  steps.push({ why: "has", has: [await store.has("chat", first.id), await store.has("other", first.id)] });
  free = 0;
  await take("no room");
  free = 1e15;
  await store.forget("chat");
  steps.push({ why: "forgotten", has: await store.has("chat", first.id) });
  return steps;
}

try {
  writeGolden("chat-worktree", [
    { part: "worktree", steps: await worktree() },
    { part: "checkpoints", steps: await checkpoints() },
  ]);
} finally {
  await rm(root, { recursive: true, force: true });
}
