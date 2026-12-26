#!/usr/bin/env node
/**
 * The cloud worker on the owner's own server (docs/design/cloud-worker.md): one task per run, started by a timer.
 *
 *   node tools/cloud-task/worker.mjs
 *
 * A task is an open issue of the repository's owner whose title starts with "gcli:". The model loop, the leak guard,
 * the closed paths and the 403 stop are ghostcli-task.mjs's: the model can never run a command. The only thing pushed
 * is a new gcli/cloud-* branch. Nothing listens on the network.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { findLeaks } from "../../packages/shared/src/leak-guard.ts";
import { BRANCH_PREFIX, DEFAULT_MODEL, branchName, chat, checkTaskText, runLoop } from "./ghostcli-task.mjs";
import { github } from "./github.mjs";

const MAX_TASK_MS = 60 * 60_000;

/**
 * Folders whose workflows run on a push to any branch (disk-scan.yml, remote-capture.yml): a change there would make
 * GitHub build and run what the model wrote. worker.test.mjs compares this with the workflows.
 */
export const RUNS_ON_PUSH = [".github/", "tools/kesher-disk-scan/", "native/remote-capture/", "packages/companion/native/"];

/** git without the key or the token in its environment. */
function git(dir, args, extra = {}) {
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, GIT_TERMINAL_PROMPT: "0", ...extra };
  return execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], { cwd: dir, env, encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "pipe"] });
}

/** A clean, shallow checkout of the base branch. Nothing in it is kept between tasks. */
export function freshCheckout(dir, url, base) {
  if (!existsSync(join(dir, ".git"))) {
    mkdirSync(dir, { recursive: true });
    git(dir, ["init", "-q"]);
    git(dir, ["remote", "add", "origin", url]);
  }
  git(dir, ["remote", "set-url", "origin", url]);
  git(dir, ["fetch", "-q", "--depth", "1", "origin", `refs/heads/${base}`]);
  git(dir, ["checkout", "-q", "-f", "--detach", "FETCH_HEAD"]);
  git(dir, ["clean", "-q", "-f", "-d", "-x"]);
}

/** Commits what the model changed and pushes it to a new gcli/cloud-* branch, whose name it returns. */
export function publish(dir, number, token) {
  git(dir, ["add", "-A"]);
  const files = git(dir, ["diff", "--cached", "--name-only", "-z", "--no-renames"]).split("\0").filter(Boolean);
  if (!files.length) throw new Error("No file changed.");
  if (files.some((f) => RUNS_ON_PUSH.some((p) => f.toLowerCase().startsWith(p)))) throw new Error("The change touches a folder that GitHub runs on push; nothing was pushed.");
  const added = git(dir, ["diff", "--cached", "--unified=0", "--no-color"]).split("\n").filter((l) => l.startsWith("+") && !l.startsWith("+++"));
  if (findLeaks(added.join("\n")).length) throw new Error("Leak guard: the change holds something private; nothing was pushed.");

  const taken = git(dir, ["ls-remote", "--heads", "origin", `refs/heads/${BRANCH_PREFIX}*`]);
  let branch = branchName(`issue-${number}`);
  for (let n = 2; taken.includes(`refs/heads/${branch}\n`); n++) branch = branchName(`issue-${number}-${n}`);
  git(dir, [
    "-c", "user.name=gcli cloud worker", "-c", "user.email=gcli-worker@users.noreply.github.com", "commit", "-q",
    "-m", `gcli cloud task: issue ${number}`,
    "-m", "Written by GhostCLI on the cloud worker. Not tested: review and run the checks before a merge.",
    "-m", "Desktop-he: משימת ענן של GhostCLI, ממתינה לבדיקה\nPhone-he: משימת ענן של GhostCLI, ממתינה לבדיקה",
  ]);
  // The token goes to git by the environment: not into .git/config and not into the process list.
  const auth = token ? { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.https://github.com/.extraheader", GIT_CONFIG_VALUE_0: `AUTHORIZATION: basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}` } : {};
  git(dir, ["push", "-q", "origin", `HEAD:refs/heads/${branch}`], auth);
  return branch;
}

/** Only our own messages reach the public issue: anything else may hold a path or an answer of a server. */
const publicReason = (e) =>
  /^(GhostCLI |Leak guard|The task text|No file changed|The change touches|The model did not|Stopped:)/.test(e.message) ? e.message : "The task failed on the server (see its log).";

/**
 * Runs at most one task. Returns what happened: "blocked" | "not-allowed" | "pc-on" | "idle" | "done" | "failed".
 *
 * @param env - The worker's settings (deploy/gcli-worker.env.example).
 * @param deps - Fakes for tests: `hub` (GitHub), `fetchImpl` (the provider), `url` (the git remote), `wait`, `log`.
 */
export async function runOnce(env, deps = {}) {
  const log = deps.log ?? console.log;
  const state = env.STATE_DIRECTORY || env.GCLI_STATE_DIR;
  if (!state) throw new Error("GCLI_STATE_DIR is not set.");
  const blocked = join(state, "blocked");
  if (existsSync(blocked)) return log(`Stopped after a refusal. Fix it, then delete ${blocked}`), "blocked";
  // The owner's own statement that GhostCLI allowed this use (docs/design/cloud-providers.md).
  if (env.GHOSTCLI_ALLOWED !== "yes") return log("GHOSTCLI_ALLOWED is not yes: nothing runs."), "not-allowed";
  const key = env.GHOSTCLI_API_KEY?.trim();
  const token = env.GITHUB_TOKEN?.trim();
  if (!key || !token) throw new Error("GHOSTCLI_API_KEY or GITHUB_TOKEN is not set.");

  const hub = deps.hub ?? github(env.GITHUB_REPO, token);
  if (!(await hub.pcIsOff())) return "pc-on";
  const next = await hub.nextTask(log);
  if (!next) return "idle";

  // Claimed before anything is sent: a task never runs twice by itself. Reopen the issue to run it again.
  await hub.close(next.number);
  const say = (text) => hub.comment(next.number, text).catch((e) => log(e.message));
  try {
    checkTaskText(next.task);
    const dir = join(state, "repo");
    freshCheckout(dir, deps.url ?? `https://github.com/${env.GITHUB_REPO}.git`, env.GCLI_BASE_BRANCH || "main");
    const deadline = Date.now() + MAX_TASK_MS;
    const fetchImpl = deps.fetchImpl ?? fetch;
    // Asked before every request, retries included: the switch stops a task that is already running.
    const guarded = async (url, init) => {
      const stop = Date.now() > deadline ? "Stopped: the task took too long." : (await hub.pcIsOff()) ? "" : "Stopped: GHOSTCLI_PC_OFF is no longer true.";
      if (stop) throw Object.assign(new Error(stop), { final: true });
      return fetchImpl(url, init);
    };
    const model = env.GHOSTCLI_MODEL?.trim() || DEFAULT_MODEL;
    const done = await runLoop(dir, next.task, (messages) => chat(messages, { key, model, fetchImpl: guarded, wait: deps.wait }), log);
    if (!done) throw new Error("The model did not finish the task within its limits. Nothing is pushed.");
    const branch = publish(dir, next.number, deps.url ? "" : token);
    await say(`Pushed to \`${branch}\`. Not tested: review it before a merge.\nhttps://github.com/${env.GITHUB_REPO}/compare/${env.GCLI_BASE_BRANCH || "main"}...${branch}`);
    return "done";
  } catch (e) {
    const reason = publicReason(e);
    log(e.message.split(key).join("[key]"));
    // 401 and 403 stop the whole worker, so the next run does not knock again.
    if (/^GhostCLI refused/.test(e.message)) writeFileSync(blocked, `${new Date().toISOString()} ${reason}\n`);
    await say(`${reason}\nReopen the issue to run it again.`);
    return "failed";
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await runOnce(process.env);
  } catch (e) {
    console.error(String(e.message).replace(/[\r\n]+/g, " "));
    process.exit(1);
  }
}
