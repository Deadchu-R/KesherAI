import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { UsageLog } from "./usage-log.js";
import type { TaskInboxDeps } from "./inbox-runner.js";
import { TASK, fakeCoder, guardedCoder, inboxFor, setup, sh, syncAndRun } from "./inbox-test-kit.js";

/** Quota failover between GhostCLI, OpenCode Go and Antigravity, the CI-fix return trip and the stale Run (split from inbox-opencode.test.ts). */

test("quota failover: hand-picked GhostCLI tasks while every GhostCLI model cools down move at once to the provider with quota (no notice); 'only this executor' waits", async () => {
  const { root, repo } = await setup({ "c-20261128-01": TASK("c-20261128-01", "ghostcli"), "c-20261128-02": TASK("c-20261128-02", "ghostcli"), "c-20261128-03": TASK("c-20261128-03", "ghostcli", "only_this: true\n") });
  const busy = Object.assign(new Error("429 Too Many Requests"), { retryAfterMs: 3_600_000 });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] }, fail: (m) => (m.startsWith("ghostcli/") ? busy : undefined) });
  const { inbox, notes } = inboxFor(repo, root, coder, { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 }, ghostcli: { enabled: true, takeHeavy: false, dailyCap: 30, models: [] } });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.pumpOpencode();
    await inbox.idle();
    for (const id of ["c-20261128-01", "c-20261128-02"]) {
      const t = await inbox.task(id);
      assert.deepEqual([t.runBy, t.executor, t.movedFrom?.from, t.status], ["opencode", "ghostcli", "ghostcli", "done"], id);
      // GhostCLI is expected back when its cooldown ends (the move note itself is cleared when the task ends).
      assert.ok((t.movedFrom?.back ?? 0) > Date.now(), id);
    }
    // It was moved the moment GhostCLI had nothing, not at the next 5-minute look: the second task never waited on it.
    const pinned = await inbox.task("c-20261128-03");
    assert.deepEqual([pinned.runBy, pinned.status, pinned.movedFrom], ["ghostcli", "deferred-quota", undefined]);
    assert.equal(notes.filter((n) => n.includes("moved to")).length, 0, "a move is not announced (Roee, 2026-11-30)");
    assert.ok(runs.every((r) => !r.title.includes("c-20261128-03") || r.model.startsWith("ghostcli/")));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("ghostcli research: runs like Gemini's on GhostCLI's model (report kept, no branch work); a sensitive one is refused; auto research goes to GhostCLI while Gemini is not connected", async () => {
  const research = (id: string, executor: string, extra = "") => TASK(id, executor, `kind: research\n${extra}`);
  const { root, repo } = await setup({ "c-20261127-58": research("c-20261127-58", "ghostcli"), "c-20261127-59": research("c-20261127-59", "auto"), "c-20261127-60": research("c-20261127-60", "ghostcli").replace("Add a clear button", "Rotate the API token") });
  const { coder, runs } = fakeCoder({ free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const asked: string[] = [];
  const { inbox } = inboxFor(repo, root, coder, {}, () => Date.now(), {
    research: { ready: () => false, run: async () => "never", viaModel: async (q, model) => (asked.push(model), `# Report\n\n${q.slice(0, 20)}\n\n## Tasks\n- [S] Do a thing`) },
  });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    const t = await inbox.task("c-20261127-58");
    assert.equal(t.status, "done");
    assert.match(t.researchReport ?? "", /## Tasks/);
    assert.equal(runs.length, 0, "no code chat for research");
    const auto = await inbox.task("c-20261127-59");
    assert.equal(auto.runBy, "ghostcli");
    assert.deepEqual(asked, ["ghostcli/claude-opus-5-5", "ghostcli/claude-opus-5-5"]);
    assert.equal((await inbox.state(true)).ghostcli?.used, 2);
    assert.equal((await inbox.task("c-20261127-60")).status === "done", false, "a sensitive research task never reaches GhostCLI");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("quota failover: OpenCode Go at its cap moves a waiting task to GhostCLI (noted, logged, run there); a sensitive one stays; with 'move my tasks too' off the PC asks", async () => {
  const { root, repo } = await setup({ "c-20261127-51": TASK("c-20261127-51", "opencode"), "c-20261127-52": TASK("c-20261127-52", "opencode").replace("Add a clear button", "Rotate the API token") });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const settings: Record<string, unknown> = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 0 }, ghostcli: { enabled: true, takeHeavy: false, dailyCap: 30, models: [] } };
  const usage = new UsageLog(join(root, "usage"));
  const { inbox } = inboxFor(repo, root, coder, settings, () => Date.now(), { usage });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    const t = await inbox.task("c-20261127-51");
    assert.equal(t.runBy, "ghostcli");
    assert.equal(t.executor, "opencode", "the task's own choice is kept");
    assert.equal(t.movedFrom?.from, "opencode");
    assert.equal(t.status, "done");
    assert.deepEqual(runs.filter((r) => r.title.includes("c-20261127-51")).map((r) => r.model), ["ghostcli/claude-opus-5-5"]);
    const log = await inbox.usageLog({ task: "c-20261127-51" });
    assert.ok(log.entries.some((e) => e.event === "quota" && /moved from opencode to ghostcli/.test(e.why ?? "")), JSON.stringify(log.entries));
    // A security task never reaches the relay: it waits on OpenCode Go for its quota.
    const s = await inbox.task("c-20261127-52");
    assert.equal(s.runBy, "opencode");
    assert.equal(s.movedFrom, undefined);
    assert.deepEqual(await inbox.quotaMoves(), [], "the moved task ended, so nothing is listed as moved now");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
  // "Move my tasks too" off: a hand-picked task is not moved; the PC asks once.
  const two = await setup({ "c-20261127-53": TASK("c-20261127-53", "opencode") });
  const c2 = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const { inbox: i2, notes } = inboxFor(two.repo, two.root, c2.coder, { ...settings, failover: { moveManual: false } });
  try {
    await i2.sync();
    await i2.loopTick();
    const t = await i2.task("c-20261127-53");
    assert.equal(t.runBy, "opencode");
    assert.ok(t.quotaAskAt, "asked (the row shows it; the note is its executor's own wait line)");
    assert.equal(notes.filter((n) => n.startsWith("↪ OpenCode Go is out of quota")).length, 1, notes.join("\n"));
  } finally {
    rmSync(two.root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("CI fix (autonomy.ts): a done, pushed task goes back once to its executor with the log, continuing from its own work", async () => {
  const { root, repo } = await setup({ "c-20261130-01": TASK("c-20261130-01", "opencode", "size: S\n") });
  const g = guardedCoder({ steps: [{ tool: "edit", args: "x" }], value: 5 });
  const prompts: string[] = [];
  const { inbox } = inboxFor(repo, root, g.coder);
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261130-01");
    assert.equal(a.status, "done");
    assert.equal(a.pushed, true);
    const firstSha = a.headSha;
    const t = await inbox.ciFix("c-20261130-01", "## CI\nerror TS2345 in a.ts");
    assert.equal(t.status, "waiting");
    assert.match(t.branch, /-partial$/);
    assert.match(t.handoff?.note ?? "", /CI failed on the pull request[\s\S]*TS2345/);
    assert.match(await sh(repo, "ls-remote", "origin", t.branch), new RegExp(firstSha!));
    // It continues from its own commit.
    const g2 = guardedCoder({ steps: [{ tool: "edit", args: "y" }], value: 6, onInject: (text) => void prompts.push(text) });
    (inbox as unknown as { d: TaskInboxDeps }).d.coder = g2.coder;
    await inbox.pumpOpencode();
    await inbox.idle();
    const b = await inbox.task("c-20261130-01");
    assert.equal(b.status, "done");
    assert.equal(await sh(repo, "rev-parse", `${b.branch}~1`), firstSha);
    // Only done, pushed tasks; and not Claude Code's.
    await assert.rejects(inbox.ciFix("nope", "x"));
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

// Windows CI: four full inbox setups with a run after each move pass the file's 5-minute limit there (35 s on Linux).
test("stale Run: an Antigravity task that waits over 12 h for the Run tap moves to an automatic executor with a history line and no notice; private, early, hand-locked and 'off' ones stay", { skip: process.platform === "win32" ? "slow on Windows CI; covered on Linux" : false }, async () => {
  const H = 3_600_000;
  const tasks = { "c-20261130-01": TASK("c-20261130-01", "antigravity"), "c-20261130-02": TASK("c-20261130-02", "antigravity").replace("risk: medium", "risk: high"), "c-20261130-03": TASK("c-20261130-03", "antigravity", "only_this: true\n") };
  const settings = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 } };
  const cases: Array<{ name: string; extra: Record<string, unknown>; hours: number; moved: string[] }> = [
    { name: "before the threshold", extra: {}, hours: 11, moved: [] },
    { name: "after the threshold", extra: {}, hours: 13, moved: ["c-20261130-01"] },
    { name: "off with 0", extra: { moveStaleHours: 0 }, hours: 40, moved: [] },
    { name: "own threshold of 2 h", extra: { moveStaleHours: 2 }, hours: 3, moved: ["c-20261130-01"] },
  ];
  for (const c of cases) {
    const { root, repo } = await setup(tasks);
    const { coder } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"] });
    let clock = Date.now();
    const { inbox, notes } = inboxFor(repo, root, coder, { ...settings, ...c.extra }, () => clock);
    try {
      await inbox.sync();
      clock += c.hours * H;
      await inbox.sync();
      await inbox.idle();
      for (const id of Object.keys(tasks)) {
        const t = await inbox.task(id);
        const moved = t.movedFrom?.reason === "stale-run";
        assert.equal(moved, c.moved.includes(id), `${c.name}: ${id}`);
        if (moved) {
          assert.equal(t.movedFrom?.from, "antigravity");
          assert.notEqual(t.runBy, "antigravity");
          assert.ok((t.movedFrom?.waitedHours ?? 0) > 0, "the page's history line (it outlives the run, unlike the watch log)");
        } else assert.equal(t.runBy, "antigravity", `${c.name}: ${id} stays`);
      }
      assert.equal(notes.filter((n) => /moved/i.test(n)).length, 0, `${c.name}: no notice for a move`);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 });
    }
  }
});

test("stale Run chain: a security task that no agent may take goes once to Claude's lead channel and keeps waiting for Run; a plain one still moves", { skip: process.platform === "win32" ? "slow on Windows CI; covered on Linux" : false }, async () => {
  const H = 3_600_000;
  const tasks = { "c-20261206-01": TASK("c-20261206-01", "antigravity"), "c-20261206-02": TASK("c-20261206-02", "antigravity").replace("risk: medium", "risk: high") };
  const { root, repo } = await setup(tasks);
  const { coder } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"] });
  const sent: Array<{ kind: string; text: string }> = [];
  let clock = Date.now();
  const { inbox } = inboxFor(repo, root, coder, { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 60 } }, () => clock, { forClaude: (kind, text) => void sent.push({ kind, text }) });
  try {
    await inbox.sync();
    clock += 13 * H;
    await inbox.sync();
    await inbox.idle();
    await inbox.sync();
    await inbox.idle();
    const plain = await inbox.task("c-20261206-01");
    assert.equal(plain.movedFrom?.reason, "stale-run");
    assert.notEqual(plain.runBy, "antigravity");
    const risky = await inbox.task("c-20261206-02");
    assert.equal(risky.runBy, "antigravity", "it keeps waiting for Run");
    assert.ok(risky.staleLeadAt);
    assert.ok(risky.watchLog?.some((l) => l.text === "moved after 12 h without Run → Claude (lead)"));
    assert.deepEqual(sent.map((m) => m.kind), ["waited-too-long"], "one message, for the security task only");
    assert.match(sent[0]!.text, /c-20261206-02/);
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

test("ask first (provider-rescue.ts): OpenCode Go at its cap and the lead chat is asked once; nothing moves; a sensitive task is never offered GhostCLI", async () => {
  const { root, repo } = await setup({ "c-20261220-11": TASK("c-20261220-11", "opencode"), "c-20261220-12": TASK("c-20261220-12", "opencode").replace("Add a clear button", "Rotate the API token") });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-pro"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const sent: { kind: string; text: string }[] = [];
  const settings: Record<string, unknown> = { opencode: { enabled: true, useFree: false, useRelay: false, dailyCap: 0 }, ghostcli: { enabled: true, takeHeavy: false, dailyCap: 30, models: [] }, failover: { askFirst: true } };
  const { inbox } = inboxFor(repo, root, coder, settings, () => Date.now(), { forClaude: (kind, text) => void sent.push({ kind, text }) });
  try {
    await inbox.sync();
    await inbox.loopTick();
    await inbox.loopTick();
    assert.equal((await inbox.task("c-20261220-11")).runBy, "opencode", "nothing moved by itself");
    assert.equal(runs.length, 0);
    const asks = sent.filter((m) => m.kind === "move-ask");
    assert.equal(asks.length, 1, "asked once per stuck state");
    assert.match(asks[0]!.text, /c-20261220-11/);
    assert.match(asks[0]!.text, /to GhostCLI/);
    assert.ok(!asks[0]!.text.split("Left where")[0]!.includes("c-20261220-12"), "the sensitive task is not in the moves");
  } finally {
    rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
