import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { SERVER_DROPS_BEFORE_MOVE, serverDropNote } from "@kesher/shared";
import type { TaskInboxDeps } from "./inbox-runner.js";
import { PRIVACY_ERROR } from "./privacy-guard.js";
import { TASK, inboxFor, setup } from "./inbox-test-kit.js";
import { rmRetry } from "./test-util.js";

/**
 * GhostCLI's server cuts a run ("The model provider did not complete the request", 11.12): the work so far is kept on
 * the task's -partial branch and the next run starts from it with a note on top; the third cut in a row moves a task
 * that is not marked sensitive to the next executor in its fallback order (Roee, 11.12), with the work kept.
 */

const CUT = "The model provider did not complete the request. Try again in a few moments.";

/** A coder that edits a file on every run and then, on GhostCLI, has its answer cut. */
function cuttingCoder() {
  const runs: Array<{ model: string; prompt: string }> = [];
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-pro"],
    free: { ghostcli: { ready: () => true, models: async () => ["ghostcli/claude-fable-5-2"] } },
    run: async ({ worktree, model, prompt, onStep }) => {
      runs.push({ model, prompt });
      onStep(2);
      writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${runs.length + 100};\n`);
      if (model.startsWith("ghostcli/")) throw new Error(CUT);
      return { text: "Changed apps/a.ts. Checked with git status." };
    },
  };
  return { coder, runs };
}

const settings = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 }, ghostcli: { enabled: true, goodHoursOnly: false, takeHeavy: true, dailyCap: 30, models: [] } };

test("ghostcli: a cut answer keeps the work and the next run continues it; the third cut moves a clean task to OpenCode Go with the work", async () => {
  const id = "c-20261211-71";
  const { root, repo } = await setup({ [id]: TASK(id, "ghostcli") });
  const { coder, runs } = cuttingCoder();
  let clock = Date.now();
  const { inbox } = inboxFor(repo, root, coder, settings, () => clock);
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    let t = await inbox.task(id);
    assert.equal(t.status, "deferred-quota", t.note);
    assert.ok(t.branch.endsWith("-partial") && t.pushed, `work kept: ${t.branch}`);
    assert.equal(Math.round(((t.retryAt ?? 0) - clock) / 60_000), 2);
    assert.match(t.handoff?.note ?? "", /cut the previous run of this task \(1 time in a row\)/);
    assert.equal(t.chain?.length ?? 0, 0, "a cut is not a failed run in the task's chain");
    assert.equal(t.failure?.code, "provider-error", "the provider's server, not a quota");

    clock += 3 * 60_000;
    await inbox.pumpGhostcli();
    await inbox.idle();
    assert.match(runs[1]?.prompt ?? "", /<handoff>\nThe model server cut the previous run of this task \(1 time in a row\)/, "the second run starts from the note");
    t = await inbox.task(id);
    assert.equal(t.status, "deferred-quota");
    assert.equal(Math.round(((t.retryAt ?? 0) - clock) / 60_000), 5);

    clock += 6 * 60_000;
    await inbox.pumpGhostcli();
    await inbox.idle();
    assert.equal(runs.filter((r) => r.model.startsWith("ghostcli/")).length, SERVER_DROPS_BEFORE_MOVE);
    await inbox.pumpOpencode();
    await inbox.idle();
    t = await inbox.task(id);
    assert.deepEqual([t.runBy, t.executor, t.movedFrom?.from, t.status], ["opencode", "ghostcli", "ghostcli", "done"]);
    const last = runs.at(-1);
    assert.equal(last?.model, "opencode-go/mimo-v2.6-pro");
    assert.match(last?.prompt ?? "", /<handoff>\nThe model server cut the previous run of this task \(3 times in a row\)/);
    assert.match(last?.prompt ?? "", /-partial, already in this folder/);
  } finally {
    await rmRetry(root);
  }
});

test("ghostcli: with nowhere to move, the cut count survives a restart and the fourth cut stops the task (14.12: no endless retries)", async () => {
  const id = "c-20261214-91";
  const { root, repo } = await setup({ [id]: TASK(id, "ghostcli") });
  const { coder, runs } = cuttingCoder();
  let clock = Date.now();
  const noMove = { ...settings, failover: { enabled: false } };
  try {
    const first = inboxFor(repo, root, coder, noMove, () => clock).inbox;
    await first.sync();
    await first.pumpGhostcli();
    await first.idle();
    assert.equal((await first.task(id)).serverDrops, 1);
    // A restart (a new inbox on the same data) keeps the count.
    const { inbox } = inboxFor(repo, root, coder, noMove, () => clock);
    await inbox.sync();
    assert.equal((await inbox.task(id)).serverDrops, 1, "the count is saved with the task");
    for (const wait of [3, 6, 16]) {
      clock += wait * 60_000;
      await inbox.pumpGhostcli();
      await inbox.idle();
    }
    const t = await inbox.task(id);
    assert.equal(runs.length, 4);
    assert.equal(t.status, "failed", t.note);
    assert.match(t.note ?? "", /cut this task 4 times in a row: stopped for review/);
    assert.equal(t.serverDrops, undefined);
    clock += 60 * 60_000;
    await inbox.pumpGhostcli();
    await inbox.idle();
    assert.equal(runs.length, 4, "a stopped task does not run again by itself");
  } finally {
    await rmRetry(root);
  }
});

test("ghostcli: a task marked sensitive at intake is never sent to GhostCLI, so no cut can move it to another provider", async () => {
  const id = "c-20261211-72";
  const { root, repo } = await setup({ [id]: TASK(id, "ghostcli").replace("Add a clear button", "Rotate the API token") });
  const { coder, runs } = cuttingCoder();
  let clock = Date.now();
  const { inbox } = inboxFor(repo, root, coder, settings, () => clock);
  try {
    await inbox.sync();
    assert.equal((await inbox.task(id)).sensitivity?.level, "sensitive");
    for (const wait of [0, 3, 6]) {
      clock += wait * 60_000;
      await inbox.pumpGhostcli();
      await inbox.idle();
    }
    const t = await inbox.task(id);
    assert.equal(t.runBy, "claude");
    assert.equal(t.movedFrom?.from, "ghostcli", "moved to Claude Code (r-20261220-64), never run on GhostCLI");
    assert.equal(runs.length, 0, "GhostCLI refuses it before any run");
  } finally {
    await rmRetry(root);
  }
});

test("serverDropNote: says what was kept, the last report and the acceptance, asks for stages, and redacts the owner's paths", () => {
  const kept = serverDropNote({ drops: 2, branch: "gcli/x-partial", summary: "Done: parser.\nLeft: the writer.", acceptance: "Round-trips a file\n- No new deps" }, { home: "/home/roee", username: "roee" });
  assert.match(kept, /2 times in a row/);
  assert.match(kept, /committed on gcli\/x-partial/);
  assert.match(kept, /Acceptance to meet:\n- Round-trips a file\n- No new deps/);
  assert.match(kept, /Work in stages/);
  const none = serverDropNote({ drops: 1 });
  assert.match(none, /1 time in a row/);
  assert.match(none, /Nothing was kept/);
  assert.ok(serverDropNote({ drops: 1, summary: "Saved /home/roee/notes.txt" }, { home: "/home/roee", username: "roee" }).includes("/home/roee") === false);
});

test("ghostcli: when the privacy guard keeps a file from GhostCLI, the task goes to Claude, never to another provider (11.12)", async () => {
  const id = "c-20261211-73";
  const { root, repo } = await setup({ [id]: TASK(id, "ghostcli") });
  const runs: string[] = [];
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-pro"],
    free: { ghostcli: { ready: () => true, models: async () => ["ghostcli/claude-fable-5-2"] } },
    run: async ({ worktree, model, onStep }) => {
      runs.push(model);
      if (model.startsWith("ghostcli/")) throw new Error(`${PRIVACY_ERROR} skip. A file this run read holds 1 password; it is not sent to ghostcli, which may train on it.`);
      onStep(2);
      writeFileSync(join(worktree, "apps", "a.ts"), "export const a = 200;\n");
      return { text: "Changed apps/a.ts. Checked with git status." };
    },
  };
  const { inbox } = inboxFor(repo, root, coder, settings);
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    await inbox.pumpOpencode();
    await inbox.idle();
    const t = await inbox.task(id);
    assert.deepEqual([t.runBy, t.executor, t.movedFrom?.from, t.status], ["claude", "claude", "ghostcli", "waiting"], t.note);
    assert.match(t.note ?? "", /Moved to .*Claude.*: a file it read holds a secret/);
    assert.deepEqual(runs, ["ghostcli/claude-fable-5-2"]);
  } finally {
    await rmRetry(root);
  }
});

test("ghostcli: a heavy OpenCode Go task whose model the user picked is not handed to GhostCLI", async () => {
  for (const model of ["", "opencode-go/mimo-v2.6-pro"]) {
    const id = "c-20261224-61";
    const { root, repo } = await setup({ [id]: TASK(id, "opencode", "size: M\n") });
    const { coder, runs } = cuttingCoder();
    // The relay answered its last check: the hand-over to GhostCLI is possible.
    coder.free!.ghostcli!.probe = async () => "OK";
    const live = { ...settings, paused: true, ghostcli: { ...settings.ghostcli } };
    const { inbox } = inboxFor(repo, root, coder, live);
    try {
      // Loaded first: a sync's probe that answers before the queue is loaded is lost with the load.
      await inbox.list();
      await inbox.sync();
      const health = async () => (await inbox.state(true)).relay?.health?.ok;
      for (let i = 0; i < 200 && !(await health()); i++) await new Promise((r) => setTimeout(r, 25));
      assert.equal(await health(), true);
      if (model) await inbox.setModel(id, model);
      live.paused = false;
      await inbox.pumpOpencode();
      await inbox.idle();
      assert.equal((await inbox.task(id)).runBy, model ? "opencode" : "ghostcli", JSON.stringify([model, runs.map((r) => r.model)]));
    } finally {
      await rmRetry(root);
    }
  }
});

test("ghostcli: a file the task names that would stop the run sends it to Claude before anything runs", async () => {
  const id = "c-20261229-01";
  const password = ["Zq9", "vT3", "kLm8"].join("");
  const { root, repo } = await setup({ [id]: TASK(id, "ghostcli").replace('Add a "Clear all" button.', "Fix the check in apps/login.ts.") });
  writeFileSync(join(repo, "apps", "login.ts"), `const password = "${password}";\n`);
  for (const args of [["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "login"], ["push", "-q", "origin", "main"]]) execFileSync("git", args, { cwd: repo });
  const { coder, runs } = cuttingCoder();
  const { inbox } = inboxFor(repo, root, coder, settings);
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    const t = await inbox.task(id);
    assert.deepEqual([t.runBy, t.movedFrom?.from, t.status, runs.length], ["claude", "ghostcli", "waiting", 0], t.note);
    assert.match(t.note ?? "", /apps\/login\.ts holds 1 password/);
  } finally {
    await rmRetry(root);
  }
});

/** A first run cut after its edit, then a run that only verifies it. `checkFails`: the task's check fails then. */
async function verifyOnly(checkFails: boolean) {
  const id = "c-20261230-01";
  const { root, repo } = await setup({ [id]: TASK(id, "ghostcli") });
  let runs = 0;
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => [],
    free: { ghostcli: { ready: () => true, models: async () => ["ghostcli/claude-fable-5-2"] } },
    run: async ({ worktree, onStep }) => {
      onStep(2);
      if (++runs > 1) return { text: "The change is already on this branch." };
      writeFileSync(join(worktree, "apps", "a.ts"), "export const a = 2;\n");
      throw new Error(CUT);
    },
  };
  let clock = Date.now();
  const { inbox } = inboxFor(repo, root, coder, settings, () => clock, {
    run: async (cwd, args) => (args[0] !== "git" || (checkFails && runs > 1) ? { code: 1, out: "check failed" } : { code: 0, out: execFileSync("git", args.slice(1), { cwd }).toString() }),
  });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    clock += 3 * 60_000;
    await inbox.pumpGhostcli();
    await inbox.idle();
    const t = await inbox.task(id);
    assert.equal(t.status, checkFails ? "partial" : "done", t.note);
    // The kept work is this run's branch: pushed, and named by its head (so a later run continues from it).
    assert.equal(t.pushed, true, t.note);
    assert.equal(execFileSync("git", ["ls-remote", "origin", `refs/heads/${t.branch}`], { cwd: repo }).toString().split("\t")[0], t.headSha);
    assert.deepEqual(t.files?.map((f) => f.path), ["apps/a.ts"]);
  } finally {
    await rmRetry(root);
  }
}

test("ghostcli: a continued partial branch that adds nothing new is judged by its work against the task's base", () => verifyOnly(false));

test("ghostcli: a continued run that adds nothing new stays partial when its check fails", () => verifyOnly(true));

test("ghostcli: a model that answers nothing until the stall window is the server's drop, not the task's failure", async () => {
  const id = "c-20261230-03";
  const { root, repo } = await setup({ [id]: TASK(id, "ghostcli") });
  let clock = Date.now();
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => [],
    free: { ghostcli: { ready: () => true, models: async () => ["ghostcli/claude-fable-5-2"] } },
    run: async ({ worktree, onStep, pulse }) => {
      onStep(1);
      writeFileSync(join(worktree, "apps", "a.ts"), "export const a = 3;\n");
      pulse?.("silent");
      clock += 60 * 60_000;
      return new Promise<never>(() => undefined);
    },
  };
  const { inbox } = inboxFor(repo, root, coder, settings, () => clock, { lookEveryMs: 1, watchEveryMs: 20 });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    const t = await inbox.task(id);
    assert.equal(t.status, "deferred-quota", t.note);
    assert.ok(t.branch.endsWith("-partial") && t.pushed, t.note);
    assert.match(t.note ?? "", /GhostCLI server unavailable/);
  } finally {
    await rmRetry(root);
  }
});
