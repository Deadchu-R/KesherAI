import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { relayHourBand, type RelayHourBand } from "@kesher/shared";
import { TaskInbox, type RunCmd, type TaskInboxDeps } from "./inbox-runner.js";

/**
 * GhostCLI's good hours (Roee, 29.11): in a band the stats call weak its tasks wait with a note (or move elsewhere
 * through the cooldown mechanism), auto routing avoids it, the checks keep counting, and the setting off is today's
 * behaviour. The durable per-band counts are seeded in the queue file.
 */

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

/** A task file: `extra` frontmatter lines after the standard ones. */
const TASK = (id: string, executor: string, extra = "") => `---
id: ${id}
title: Add a clear button ${id}
executor: ${executor}
risk: medium
allowed_paths: [apps/**]
check: git status
max_files: 5
${extra}---

## Goal
Add a "Clear all" button.

## Acceptance
The button empties the list.
`;

/** A project with an origin, tasks on its inbox branch and (optionally) a research report on main. */
async function setup(tasks: Record<string, string>, report?: string) {
  const root = mkdtempSync(join(tmpdir(), "kesher-ocgo-"));
  const origin = join(root, "origin.git");
  const repo = join(root, "repo");
  await sh(root, "init", "--quiet", "--bare", "-b", "main", origin);
  await sh(root, "clone", "--quiet", origin, repo);
  await sh(repo, "checkout", "-q", "-b", "main");
  mkdirSync(join(repo, "apps"), { recursive: true });
  writeFileSync(join(repo, "apps", "a.ts"), "export const a = 1;\n");
  if (report) {
    mkdirSync(join(repo, "docs", "research"), { recursive: true });
    writeFileSync(join(repo, "docs", "research", "r1.md"), report);
  }
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", "init");
  await sh(repo, "push", "-q", "origin", "main");
  const claude = join(root, "claude");
  await sh(root, "clone", "--quiet", origin, claude);
  await sh(claude, "checkout", "-q", "--orphan", "kesher-inbox");
  await sh(claude, "rm", "-rfq", ".");
  mkdirSync(join(claude, "tasks"), { recursive: true });
  writeFileSync(join(claude, "tasks", "README.md"), "inbox\n");
  for (const [id, text] of Object.entries(tasks)) writeFileSync(join(claude, "tasks", `${id}.md`), text);
  await sh(claude, "add", "-A");
  await sh(claude, "commit", "-q", "-m", "tasks");
  await sh(claude, "push", "-q", "origin", "kesher-inbox");
  return { root, repo };
}

/** A fake OpenCode Go coder: writes a file in the worktree, or throws what `fail` says. */
function fakeCoder(o: { ready?: boolean; fail?: (model: string) => Error | undefined; listed?: string[]; idle?: (model: string) => boolean; free?: Record<string, string[]>; usage?: { used: number; limit: number; remaining: number } } = {}) {
  const runs: Array<{ model: string; title: string; prompt: string }> = [];
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => o.ready ?? true,
    models: async () => o.listed ?? ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: Object.fromEntries(Object.entries(o.free ?? {}).map(([id, ids]) => [id, { ready: () => true, models: async () => ids, ...(id === "openrouter" && o.usage ? { usage: async () => o.usage } : {}) }])),
    run: async ({ worktree, model, title, prompt, onStep }) => {
      runs.push({ model, title, prompt });
      const err = o.fail?.(model);
      if (err) throw err;
      onStep(2);
      if (o.idle?.(model)) return { text: "" };
      writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${runs.length + 1};\n`);
      return { text: "Changed apps/a.ts. Checked with git status." };
    },
  };
  return { coder, runs };
}

/** How many times a test inbox tried to start Antigravity (it must stay 0 without the user's Run answer). */

function inboxFor(repo: string, root: string, coder: TaskInboxDeps["coder"], settings: Record<string, unknown> = {}, now = () => Date.now(), extra: Partial<TaskInboxDeps> = {}) {
  const notes: string[] = [];
  const inbox = new TaskInbox({
    settings: () => ({ enabled: true, repo, branch: "kesher-inbox", dailyCap: 10, ...settings, failover: { askFirst: false, ...(settings.failover as object | undefined) } }), // read each time: a test may change `settings`
    file: join(root, "inbox.json"),
    git,
    run: async (cwd, args) => (args[0] === "git" ? git(cwd, args.slice(1)) : { code: 1, out: "not in tests" }),
    startAgent: () => {
      return Promise.reject(new Error("Antigravity must not start for an OpenCode Go task"));
    },
    notify: (t, b) => void notes.push(`${t} ${b}`),
    busy: async () => ({ free: true, reasons: [] }),
    ...(coder ? { coder } : {}),
    now,
    ...extra,
  });
  return { inbox, notes };
}


/** The current band on this PC, and eight bands where only `band` has the given counts. */
const BAND = relayHourBand(Date.now(), new Date().getTimezoneOffset());
const bands = (b: Partial<RelayHourBand>, at = BAND): RelayHourBand[] => Array.from({ length: 8 }, (_, band) => ({ band, probes: 0, probesOk: 0, runs: 0, ok: 0, ...(band === at ? b : {}) }));
const WEAK = { runs: 5, ok: 0 };
const GOOD = { runs: 5, ok: 5 };

/** The queue file with durable hour counts (the local date of today, so no decay applies yet). */
function seed(root: string, relayHours?: RelayHourBand[]): void {
  const day = new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  writeFileSync(join(root, "inbox.json"), JSON.stringify({ tasks: [], today: { date: "", used: 0 }, ...(relayHours ? { relayHours: { bands: relayHours, decayedOn: day } } : {}) }));
}

const NOGC = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 } };
const ghostcli = (more: Record<string, unknown> = {}) => ({ ghostcli: { enabled: true, takeHeavy: false, dailyCap: 30, models: [], ...more } });
const FREE = { ghostcli: ["ghostcli/claude-opus-5-5"] };

test("good hours: in a weak band a hand-picked 'only this executor' GhostCLI task waits with the bilingual note; no run starts", async () => {
  const { root, repo } = await setup({ "c-20261129-01": TASK("c-20261129-01", "ghostcli", "only_this: true\n") });
  seed(root, bands(WEAK));
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: FREE });
  const { inbox } = inboxFor(repo, root, coder, { ...NOGC, ...ghostcli() });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    const t = await inbox.task("c-20261129-01");
    assert.deepEqual([t.runBy, t.status], ["ghostcli", "waiting"]);
    assert.match(t.note ?? "", /^ממתין לשעות הטובות של GhostCLI \(מ-\d\d:00\) \/ Waiting for GhostCLI's good hours \(from \d\d:00\)$/);
    assert.equal(runs.length, 0);
    const h = (await inbox.state(true)).ghostcli?.hours;
    assert.equal(h?.allowed[BAND], false);
    assert.ok(h?.waitingUntil && h.waitingUntil > Date.now());
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("good hours: a hand-picked GhostCLI task without 'only this executor' moves to another provider in a weak band", async () => {
  const { root, repo } = await setup({ "c-20261129-02": TASK("c-20261129-02", "ghostcli") });
  seed(root, bands(WEAK));
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: FREE });
  const { inbox } = inboxFor(repo, root, coder, { ...NOGC, ...ghostcli() });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.pumpOpencode();
    await inbox.idle();
    const t = await inbox.task("c-20261129-02");
    assert.deepEqual([t.runBy, t.movedFrom?.from], ["opencode", "ghostcli"]);
    assert.ok(runs.every((r) => !r.model.startsWith("ghostcli/")));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("good hours: a good (or unknown) band runs GhostCLI as before; the setting off ignores a weak band", async () => {
  for (const [name, counts, extra] of [["good", GOOD, {}], ["unknown", {}, {}], ["off", WEAK, { goodHoursOnly: false }], ["manual list names this band", WEAK, { hours: [BAND] }]] as const) {
    const { root, repo } = await setup({ "c-20261129-03": TASK("c-20261129-03", "ghostcli", "only_this: true\n") });
    seed(root, bands(counts));
    const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: FREE });
    const { inbox } = inboxFor(repo, root, coder, { ...NOGC, ...ghostcli(extra) });
    try {
      await inbox.sync();
      await inbox.pumpGhostcli();
      await inbox.idle();
      assert.equal((await inbox.task("c-20261129-03")).status, "done", name);
      assert.ok(runs.some((r) => r.model.startsWith("ghostcli/")), name);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("good hours: the manual list overrides the learned bands (a good band outside it waits)", async () => {
  const { root, repo } = await setup({ "c-20261129-04": TASK("c-20261129-04", "ghostcli", "only_this: true\n") });
  seed(root, bands(GOOD));
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: FREE });
  const { inbox } = inboxFor(repo, root, coder, { ...NOGC, ...ghostcli({ hours: [(BAND + 4) % 8] }) });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    assert.equal((await inbox.task("c-20261129-04")).status, "waiting");
    assert.equal(runs.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("good hours: auto routing keeps research off GhostCLI in a weak band, and to GhostCLI in a good one", async () => {
  for (const [counts, want] of [[WEAK, "gemini"], [GOOD, "ghostcli"]] as const) {
    const { root, repo } = await setup({ "c-20261129-05": TASK("c-20261129-05", "auto", "kind: research\n") });
    seed(root, bands(counts));
    const { coder } = fakeCoder({ free: FREE });
    const { inbox } = inboxFor(repo, root, coder, {}, () => Date.now(), { research: { ready: () => false, run: async () => "never", viaModel: async () => "# Report\n\n## Tasks\n- [S] x" } });
    try {
      await inbox.sync();
      assert.equal((await inbox.task("c-20261129-05")).runBy, want);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("good hours: the first load builds the durable bands once from the relay log (nothing counted twice)", async () => {
  const { root, repo } = await setup({});
  const now = Date.now();
  const log = [{ at: now, id: "probe", model: "ghostcli/x", status: "probe-ok", ms: 5 }, { at: now, id: "t1", model: "ghostcli/x", status: "done", ms: 5 }, { at: now, id: "t2", model: "ghostcli/x", status: "failed", ms: 5 }];
  writeFileSync(join(root, "inbox.json"), JSON.stringify({ tasks: [], today: { date: "", used: 0 }, relayLog: log }));
  const { coder } = fakeCoder({ free: FREE });
  const { inbox } = inboxFor(repo, root, coder, ghostcli());
  try {
    const h = (await inbox.state(true)).ghostcli?.hours;
    assert.equal(h?.verdicts.length, 8);
    await inbox.sync();
    const saved = JSON.parse((await import("node:fs")).readFileSync(join(root, "inbox.json"), "utf8")).relayHours.bands[BAND];
    assert.deepEqual([saved.probes, saved.probesOk, saved.runs, saved.ok], [1, 1, 2, 1]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
