import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KNOWN_MODELS, RELAY_PIN, isFreeOpencodeModel, OPENCODE_DEFAULTS, opencodeFreeFirst, opencodeFreeModel, opencodeModelFor, opencodeModelOrder } from "@kesher/shared";
import { inboxSnapshot } from "./agent-activity.js";
import { UsageLog } from "./usage-log.js";
import { OPENCODE_LIMIT_MS, type TaskInboxDeps } from "./inbox-runner.js";
import { TASK, agyStartCount, fakeCoder, guardedCoder, inboxFor, setup, sh, syncAndRun } from "./inbox-test-kit.js";
import { taskSize } from "./task-inbox.js";

/**
 * The `opencode` executor (OpenCode Go, the flat coding plan): routing while Antigravity is out, the model by size,
 * its daily cap, the 429 back-off and "no key, not used". A local bare repo and a fake coder stand in for GitHub and
 * the code chat.
 */

test("opencode: the model by size (S cheap, M/L strong; a task's own OpenCode Go model wins)", () => {
  const s = { small: "opencode-go/mimo-v2.6-flash", strong: "opencode-go/mimo-v2.6-pro" };
  assert.equal(opencodeModelFor({ size: "S" }, s), "opencode-go/mimo-v2.6-flash");
  assert.equal(opencodeModelFor({ size: "M" }, s), "opencode-go/mimo-v2.6-pro");
  assert.equal(opencodeModelFor({ size: "L" }, s), "opencode-go/mimo-v2.6-pro");
  assert.equal(opencodeModelFor({ size: "S", model: "opencode-go/minimax-m3" }, s), "opencode-go/minimax-m3");
  // An Antigravity model name in the task does not leak into OpenCode Go.
  assert.equal(opencodeModelFor({ size: "S", model: "Claude Opus 4.6 (Thinking)" }, s), "opencode-go/mimo-v2.6-flash");
  assert.equal(opencodeModelFor({}, { small: "", strong: "" }), OPENCODE_DEFAULTS.strong);
  // No size in the file: guessed from the limits.
  assert.equal(taskSize({ maxFiles: 2, risk: "low" }), "S");
  assert.equal(taskSize({ maxFiles: 10, risk: "low" }), "M");
  assert.equal(taskSize({ maxFiles: 40, risk: "medium" }), "L");
});

test("opencode: an explicit task runs by itself on its size's model, on an ocgo/* branch, checked, pushed and shown", async () => {
  const { root, repo } = await setup({ "c-20261122-01": TASK("c-20261122-01", "opencode", "size: S\n"), "c-20261122-02": TASK("c-20261122-02", "opencode", "size: M\n") });
  const { coder, runs } = fakeCoder();
  const { inbox, notes } = inboxFor(repo, root, coder);
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261122-01");
    const b = await inbox.task("c-20261122-02");
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"]);
    assert.deepEqual([a.runBy, a.status, a.modelUsed, a.pushed, a.steps], ["opencode", "done", "OpenCode Go · mimo-v2.6-flash", true, 2]);
    assert.match(a.branch, /^ocgo\/c-20261122-01-/);
    assert.equal(b.modelUsed, "OpenCode Go · mimo-v2.6-pro");
    // The branch is on origin (never main), committed as KesherAI.
    assert.match(await sh(repo, "ls-remote", "origin", a.branch), /refs\/heads\/ocgo\//);
    assert.match(await sh(repo, "log", "-1", "--format=%an %B", `origin/${a.branch}`).catch(async () => (await sh(repo, "fetch", "-q", "origin", a.branch), sh(repo, "log", "-1", "--format=%B", "FETCH_HEAD"))), /run by OpenCode Go \(OpenCode Go · mimo-v2\.6-flash\)/);
    // Hebrew notes when it starts and ends.
    assert.ok(notes.some((n) => n.startsWith("◈ OpenCode Go התחיל משימה")), notes.join("\n"));
    assert.ok(notes.some((n) => n.startsWith("✓ OpenCode Go סיים משימה")), notes.join("\n"));
    // The hub's Agents page: the task inbox's run, with its model.
    const snap = inboxSnapshot(a, undefined, "asks");
    assert.deepEqual([snap?.source, snap?.model, snap?.state], ["inbox", "OpenCode Go · mimo-v2.6-flash", "done"]);
    const st = await inbox.state(true);
    assert.deepEqual([st.opencode?.ready, st.opencode?.used, st.opencode?.models.length], [true, 2, 2]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: auto routing gives S/M code tasks to OpenCode Go only while Antigravity is out (L goes to GhostCLI, never Antigravity by itself)", async () => {
  const tasks = { "c-20261122-03": TASK("c-20261122-03", "auto"), "c-20261122-04": TASK("c-20261122-04", "auto", "size: L\n") };
  // Antigravity has room: an auto code task still goes to OpenCode Go, which runs by itself (Roee, 26.11).
  {
    const { root, repo } = await setup(tasks);
    const { coder } = fakeCoder();
    const { inbox } = inboxFor(repo, root, coder, { dailyCap: 10 });
    try {
      await syncAndRun(inbox);
      assert.equal((await inbox.task("c-20261122-03")).runBy, "opencode", "auto code runs by itself (26.11)");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // Antigravity's daily cap is spent: the M task goes to OpenCode Go and runs; the L one stays for Antigravity/Claude.
  {
    const { root, repo } = await setup(tasks);
    const { coder, runs } = fakeCoder();
    const { inbox } = inboxFor(repo, root, coder, { dailyCap: 0 });
    try {
      await syncAndRun(inbox);
      const t = await inbox.task("c-20261122-03");
      assert.deepEqual([t.runBy, t.status], ["opencode", "done"]);
      // Nothing assigns Antigravity by itself (r-20261220-65): the L task goes to GhostCLI, (its row note says why until GhostCLI's own wait note replaces it).
      assert.equal((await inbox.task("c-20261122-04")).runBy, "ghostcli");
      assert.deepEqual(runs.map((r) => r.model), ["opencode-go/mimo-v2.6-pro"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
  // Antigravity out but OpenCode Go turned off: nothing goes there.
  {
    const { root, repo } = await setup(tasks);
    const { coder, runs } = fakeCoder();
    const { inbox } = inboxFor(repo, root, coder, { dailyCap: 0, opencode: { enabled: false } });
    try {
      await syncAndRun(inbox);
      assert.equal((await inbox.task("c-20261122-03")).runBy, "ghostcli");
      assert.equal(runs.length, 0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("opencode: no key, not used (auto goes to GhostCLI, not Antigravity; an explicit task waits with a note)", async () => {
  const { root, repo } = await setup({ "c-20261122-05": TASK("c-20261122-05", "auto"), "c-20261122-06": TASK("c-20261122-06", "opencode") });
  const { coder, runs } = fakeCoder({ ready: false });
  const { inbox } = inboxFor(repo, root, coder, { dailyCap: 0 });
  try {
    await syncAndRun(inbox);
    assert.equal((await inbox.task("c-20261122-05")).runBy, "ghostcli");
    const t = await inbox.task("c-20261122-06");
    assert.deepEqual([t.runBy, t.status], ["opencode", "waiting"]);
    assert.match(t.note ?? "", /Waiting for the OpenCode Go connection/);
    assert.equal(runs.length, 0);
    assert.equal((await inbox.state(true)).opencode?.ready, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: its daily cap holds the rest of the line", async () => {
  const { root, repo } = await setup({ "c-20261122-07": TASK("c-20261122-07", "opencode"), "c-20261122-08": TASK("c-20261122-08", "opencode") });
  const { coder, runs } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 1 } });
  try {
    await syncAndRun(inbox);
    assert.equal(runs.length, 1);
    const second = await inbox.task("c-20261122-08");
    assert.equal(second.status, "waiting");
    assert.match(second.note ?? "", /Today's limit of 1 OpenCode Go tasks/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: a 429 marks it out until Retry-After (else 5 hours) and stops feeding it; it goes again after", async () => {
  const { root, repo } = await setup({ "c-20261122-09": TASK("c-20261122-09", "opencode"), "c-20261122-10": TASK("c-20261122-10", "opencode") });
  let now = 1_800_000_000_000;
  let fail: Error | undefined = Object.assign(new Error("POST https://opencode.ai/zen/go/v1/chat/completions → 429 Too Many Requests: usage limit reached"), { rateHeaders: { "retry-after": "600" } });
  const { coder, runs } = fakeCoder({ fail: () => fail });
  const { inbox, notes } = inboxFor(repo, root, coder, {}, () => now);
  try {
    await syncAndRun(inbox);
    // Each 429 blocks only its model; the task went on through all four (two tries a run) before the family was out.
    assert.equal(runs.length, 4);
    const t = await inbox.task("c-20261122-09");
    assert.equal(t.status, "deferred-quota");
    assert.match(t.note ?? "", /OpenCode Go limit reached until/);
    assert.ok(notes.some((n) => n.startsWith("⏸ OpenCode Go הגיע למגבלה")), notes.join("\n"));
    assert.equal((await inbox.state(true)).opencode?.until, now + 600_000);
    // The second task is not fed to it while the limit holds.
    assert.equal((await inbox.task("c-20261122-10")).status, "waiting");
    await inbox.pumpOpencode();
    assert.equal(runs.length, 4);
    // After the reset both go, in order.
    fail = undefined;
    now += 601_000;
    await inbox.pumpOpencode();
    assert.deepEqual([(await inbox.task("c-20261122-09")).status, (await inbox.task("c-20261122-10")).status], ["done", "done"]);
    // A 429 that does not say how long: 5 hours.
    await syncAndRun(inbox);
    const later = await inbox.add({ title: "One more", goal: "Do it.", executor: "opencode", check: "git status" });
    fail = new Error("429 rate limit");
    await inbox.pumpOpencode();
    assert.equal((await inbox.task(later.id)).status, "deferred-quota");
    assert.equal((await inbox.state(true)).opencode?.until, now + OPENCODE_LIMIT_MS);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: a 429 blocks only that model; the task goes once more on the next free one", async () => {
  const { root, repo } = await setup({ "c-20261122-11": TASK("c-20261122-11", "opencode"), "c-20261122-12": TASK("c-20261122-12", "opencode") });
  const now = 1_800_000_000_000;
  const { coder, runs } = fakeCoder({ fail: () => (runs.length === 1 ? Object.assign(new Error("429 usage limit reached"), { rateHeaders: { "retry-after": "900" } }) : undefined) });
  const { inbox } = inboxFor(repo, root, coder, {}, () => now);
  try {
    await syncAndRun(inbox);
    // The first task: strong (pro) answered 429, flash took it over and finished it.
    assert.deepEqual(runs.slice(0, 2).map((r) => r.model), ["opencode-go/mimo-v2.6-pro", "opencode-go/mimo-v2.6-flash"]);
    const t = await inbox.task("c-20261122-11");
    assert.equal(t.status, "done");
    assert.match(t.modelUsed ?? "", /mimo-v2\.6-flash/);
    // The family is not blocked: only pro is cooling (900 s); the next task starts on the next free model.
    const st = (await inbox.state(true)).opencode;
    assert.equal(st?.until, undefined);
    assert.deepEqual(st?.cooldowns, { "opencode-go/mimo-v2.6-pro": now + 900_000 });
    assert.equal(runs[2]?.model, "opencode-go/mimo-v2.6-flash");
    assert.equal((await inbox.task("c-20261122-12")).status, "done");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: the fallback order and the free-model pick (kimi only when configured)", () => {
  const def = opencodeModelOrder(OPENCODE_DEFAULTS);
  assert.deepEqual(def, ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro", "opencode-go/deepseek-v4.1-flash", "opencode-go/glm-5.3"]);
  assert.ok(!def.some((m) => m.includes("kimi")));
  // Configured small/strong come first, kimi included when the user chose it.
  assert.deepEqual(opencodeModelOrder({ small: "opencode-go/kimi-k3", strong: "opencode-go/glm-5.3" }).slice(0, 3), ["opencode-go/kimi-k3", "opencode-go/glm-5.3", "opencode-go/mimo-v2.6-flash"]);
  const now = 1000;
  assert.equal(opencodeFreeModel(def, {}, now, "opencode-go/mimo-v2.6-pro"), "opencode-go/mimo-v2.6-pro");
  assert.equal(opencodeFreeModel(def, { "opencode-go/mimo-v2.6-pro": 2000 }, now, "opencode-go/mimo-v2.6-pro"), "opencode-go/mimo-v2.6-flash");
  // An expired cooldown is free again; a skipped model is never returned; all cooling: undefined.
  assert.equal(opencodeFreeModel(def, { "opencode-go/mimo-v2.6-pro": 999 }, now, "opencode-go/mimo-v2.6-pro"), "opencode-go/mimo-v2.6-pro");
  assert.equal(opencodeFreeModel(def, {}, now, undefined, ["opencode-go/mimo-v2.6-flash"]), "opencode-go/mimo-v2.6-pro");
  assert.equal(opencodeFreeModel(def, Object.fromEntries(def.map((m) => [m, 5000])), now), undefined);
});

test("opencode: the research loop fills the gap while Antigravity is out (M tasks; lead tasks stay)", async () => {
  const report = ["# Report", "", "## Tasks", "- **A1** — Add a sort button: Size M, who AGY.", "- **A2** — Rewrite the sync engine: Size L, who LEAD.", ""].join("\n");
  const { root, repo } = await setup({}, report);
  const { coder, runs } = fakeCoder();
  // Handoff off: this test is about the loop (a partial run would be handed on, see the handoff test).
  const { inbox } = inboxFor(repo, root, coder, { dailyCap: 0, handoff: false });
  try {
    await syncAndRun(inbox);
    const tasks = await inbox.list();
    const made = tasks.find((t) => t.title.includes("sort button"));
    // Its check (typecheck and lint) cannot run in the test, so the work is kept as partial: it ran all the same.
    assert.deepEqual([made?.runBy, made?.size, made?.status], ["opencode", "M", "partial"]);
    assert.ok(!tasks.some((t) => t.title.includes("sync engine")));
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/mimo-v2.6-pro"]);
    assert.equal(inbox.researchBacklog().lead.length, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: the plan's free models go first and do not count toward the daily cap", async () => {
  const { root, repo } = await setup({ "c-20261122-21": TASK("c-20261122-21", "opencode", "size: S\n"), "c-20261122-22": TASK("c-20261122-22", "opencode", "size: S\n") });
  const listed = ["opencode-go/beam-free", "opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"];
  const { coder, runs } = fakeCoder({ listed });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 1 } });
  try {
    await inbox.state(true); // asks the connection for its models, as the settings card does
    await syncAndRun(inbox);
    // Both ran on Beam Free, past a cap of 1: free runs cost nothing.
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/beam-free", "opencode-go/beam-free"]);
    assert.equal((await inbox.state(true)).opencode?.used, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: free models are only those the connection lists, and off with useFree false", () => {
  assert.deepEqual(opencodeFreeFirst({}, ["opencode-go/beam-free", "opencode-go/glm-5.3"]), ["opencode-go/beam-free"]);
  assert.deepEqual(opencodeFreeFirst({ useFree: false }, ["opencode-go/beam-free"]), []);
  assert.deepEqual(opencodeFreeFirst({}, []), []);
  // Contributor models share data: free, but only with the training setting and a safe task (see the free-services tests).
  assert.equal(isFreeOpencodeModel("opencode-go/iceman-contributor-free"), true);
  assert.equal(isFreeOpencodeModel("opencode-go/mimo-v2.6-flash"), false);
});

// ---- the work loop (work-loop.ts, a-20261122-05): the same harness, with a fake clock ----

test("work loop: with a free OpenCode Go model open, Antigravity's line takes 3 and the next S/M tasks go to OpenCode Go", async () => {
  const report = ["# Report", "", "## Tasks", ...[1, 2, 3, 4, 5].map((n) => `- **A${n}** — Add the ${["sort", "filter", "export", "import", "search"][n - 1]} button number ${n}: Size M, who AGY.`), ""].join("\n");
  const { root, repo } = await setup({}, report);
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/beam-free", "opencode-go/mimo-v2.6-pro"] });
  const { inbox } = inboxFor(repo, root, coder);
  try {
    await inbox.state(true); // the connection's models, as the settings card asks
    await syncAndRun(inbox);
    const tasks = await inbox.list();
    // The test has no Antigravity (its start fails), so only the counts are checked: 3 made for its line.
    assert.equal(tasks.filter((t) => t.runBy === "antigravity").length, 3, "Antigravity's line is filled to 3");
    assert.equal(tasks.filter((t) => t.runBy === "opencode").length, 2, "the rest went to OpenCode Go's free model");
    assert.ok(runs.every((r) => r.model === "opencode-go/beam-free"));
    assert.equal((await inbox.state(true)).loop?.state, "running");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("work loop: an empty backlog offers the standing task (once a day, with the loop focus) and the 21:00 summary comes once", async () => {
  const day = (h: number, d = 23) => new Date(2026, 10, d, h, 5).getTime();
  let now = day(9);
  const { root, repo } = await setup({ "c-20261122-16": TASK("c-20261122-16", "antigravity", "kind: research\n") });
  const { inbox, notes } = inboxFor(repo, root, undefined, {}, () => now);
  try {
    await inbox.sync();
    await inbox.skip("c-20261122-16", "The template ran before."); // the template's own run is over
    await inbox.loopTick();
    const copy = (await inbox.list()).find((t) => t.standing && !t.standingOf);
    assert.ok(copy, "a standing copy was made");
    assert.match((await inbox.task(copy.id)).goal, /Loop focus[\s\S]*INDEX\.md[\s\S]*co-developer/);
    // Offered, not started: "Run this task in Antigravity?" on the PC and the phone; Run is the user's tap.
    assert.equal(copy.status, "waiting");
    assert.ok(copy.runAsk, "asked");
    assert.equal(inbox.queues().antigravity.length, 0);
    assert.equal(notes.filter((n) => n.startsWith("✦ Run this task in Antigravity?") && n.includes(copy.id)).length, 1);
    await inbox.loopTick();
    assert.equal((await inbox.list()).filter((t) => t.standing && !t.standingOf).length, 1, "not a second one");
    assert.equal(notes.filter((n) => n.startsWith("✦ Run this task in Antigravity?") && n.includes(copy.id)).length, 1, "asked once today");
    assert.ok(!notes.some((n) => n.includes("סיכום יומי")), "no summary before 21:00");
    now = day(21);
    await inbox.loopTick();
    await inbox.loopTick();
    assert.equal(notes.filter((n) => n.includes("סיכום יומי")).length, 1, "one summary at 21:00");
    assert.match(notes.find((n) => n.includes("סיכום יומי")) ?? "", /0 done, 0 failed/);
    assert.equal((await inbox.state(true)).loop?.state, "running");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("work loop: research tasks for Antigravity wait; one Run? ask at a time, never a start (sync, loop ticks, a free slot)", async () => {
  const report = ["# Report", "", "## Tasks", ...[1, 2, 3].map((n) => `- **A${n}** — Add the ${["sort", "filter", "export"][n - 1]} button number ${n}: Size M, who AGY.`), ""].join("\n");
  const { root, repo } = await setup({}, report);
  const { inbox, notes } = inboxFor(repo, root, undefined, {});
  agyStartCount.reset();
  try {
    await inbox.sync();
    for (let i = 0; i < 3; i++) {
      await inbox.loopTick();
      await inbox.pump();
      await inbox.idle();
    }
    const agy = (await inbox.list()).filter((t) => t.runBy === "antigravity" && !t.standing);
    assert.equal(agy.length, 3);
    assert.equal(agyStartCount.starts, 0, "Antigravity was never started");
    assert.ok(agy.every((t) => t.status === "waiting"), "every one waits for the user's Run");
    assert.equal(inbox.queues().antigravity.length, 0, "the loop puts nothing in Antigravity's line");
    assert.equal(agy.filter((t) => t.runAsk).length, 1, "one ask at a time, the first in line");
    assert.equal(notes.filter((n) => n.startsWith("✦ Run this task in Antigravity?")).length, 1);
    // The ask is the user's way in: Run answers it, and then (and only then) Antigravity starts.
    const ask = inbox.openAsks()[0]!.ask;
    await inbox.answerRun(ask.requestId, "allow", "pc").catch(() => undefined);
    assert.equal(agyStartCount.starts, 1, "started only by the answer");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: a free model that changes nothing hands the task to a paid model, which counts", async () => {
  const { root, repo } = await setup({ "c-20261122-23": TASK("c-20261122-23", "opencode", "size: S\n") });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/beam-free", "opencode-go/mimo-v2.6-flash"], idle: (m) => m === "opencode-go/beam-free" });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 5 } });
  try {
    await inbox.state(true);
    await syncAndRun(inbox);
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/beam-free", "opencode-go/mimo-v2.6-flash"]);
    const t = await inbox.task("c-20261122-23");
    assert.equal(t.status, "done");
    assert.equal((await inbox.state(true)).opencode?.used, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

const lowS = (id: string) => TASK(id, "opencode", "size: S\n").replace("risk: medium", "risk: low");

test("opencode: every free option failed and the paid cap is reached: the task waits (deferred-quota), it does not fail", async () => {
  const { root, repo } = await setup({ "c-20261123-31": TASK("c-20261123-31", "opencode", "size: S\n") });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/beam-free", "opencode-go/mimo-v2.6-flash"], idle: (m) => m === "opencode-go/beam-free" });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 0 } });
  try {
    await inbox.state(true);
    await syncAndRun(inbox);
    assert.deepEqual(runs.map((r) => r.model), ["opencode-go/beam-free"]);
    const t = await inbox.task("c-20261123-31");
    assert.equal(t.status, "deferred-quota");
    assert.match(t.note ?? "", /limit.*reached/); // the pump then holds it with its own note until a free model is open or tomorrow
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("free services: Z.ai, then OpenRouter (402 = out until tomorrow), then Mistral for a safe task; only free ids run; counted per service", async () => {
  const { root, repo } = await setup({ "c-20261123-32": lowS("c-20261123-32") });
  const { coder, runs } = fakeCoder({
    listed: ["opencode-go/mimo-v2.6-flash"],
    free: { zai: ["zai/glm-4.7-flash", "zai/glm-5-paid"], openrouter: ["openrouter/openrouter/free", "openrouter/openai/gpt-5", "openrouter/qwen/qwen3-coder:free"], mistral: ["mistral/devstral-small-latest"] },
    idle: (m) => m === "zai/glm-4.7-flash",
    fail: (m) => (m === "openrouter/openrouter/free" ? new Error("402 Payment Required: negative balance") : undefined),
  });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 5 } });
  try {
    await inbox.state(true);
    await syncAndRun(inbox);
    assert.deepEqual(runs.map((r) => r.model), ["zai/glm-4.7-flash", "openrouter/openrouter/free", "mistral/devstral-small-latest"]);
    assert.ok(runs.every((r) => !r.model.includes("gpt-5") && !r.model.includes("paid")));
    const t = await inbox.task("c-20261123-32");
    assert.equal(t.status, "done");
    assert.equal(t.modelUsed, "Mistral · devstral-small-latest");
    assert.equal(t.mayTrain, true);
    const st = await inbox.state(true);
    assert.equal(st.opencode?.used, 0); // free runs never count toward the paid cap
    const or = st.free?.find((f) => f.id === "openrouter");
    assert.equal(or?.limit, 50);
    assert.ok((or?.used ?? 0) >= 1 && or?.until && or.until > Date.now()); // the failed attempt counted; out until tomorrow
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("free services: a medium-risk task, an M task, or the setting off never reaches a service that may train", async () => {
  const cases: Array<[string, string, Record<string, unknown>]> = [
    ["c-20261123-33", TASK("c-20261123-33", "opencode", "size: S\n"), {}], // risk medium
    ["c-20261123-34", lowS("c-20261123-34"), { freeTrainingOk: false }],
    ["c-20261123-35", TASK("c-20261123-35", "opencode", "size: M\n").replace("risk: medium", "risk: low"), {}], // M: no free service at all
  ];
  for (const [id, text, oc] of cases) {
    const { root, repo } = await setup({ [id]: text });
    const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"], free: { mistral: ["mistral/devstral-small-latest"], "nvidia-nim": ["nvidia-nim/qwen/qwen3-coder"], gemini: ["gemini/gemini-2.5-flash"] } });
    const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 5, ...oc } });
    try {
      await inbox.state(true);
      await syncAndRun(inbox);
      assert.ok(runs.length >= 1 && runs.every((r) => r.model.startsWith("opencode-go/")), `${id}: ${runs.map((r) => r.model).join()}`);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("free services: a task about security stays off services that may train, but may use Z.ai", async () => {
  const text = lowS("c-20261123-36").replace("Add a clear button", "Fix the password check on the button");
  const { root, repo } = await setup({ "c-20261123-36": text });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-flash"], free: { zai: ["zai/glm-4.7-flash"], mistral: ["mistral/devstral-small-latest"] }, idle: (m) => m === "zai/glm-4.7-flash" });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 5 } });
  try {
    await inbox.state(true);
    await syncAndRun(inbox);
    assert.deepEqual(runs.map((r) => r.model), ["zai/glm-4.7-flash", "opencode-go/mimo-v2.6-flash"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("privacy guard: a file the task read holds a secret, so the task leaves the service that may train for one that does not", async () => {
  const { root, repo } = await setup({ "c-20261123-37": lowS("c-20261123-37") });
  const { coder, runs } = fakeCoder({
    listed: ["opencode-go/mimo-v2.6-flash"],
    free: { gemini: ["gemini/gemini-2.5-flash"], mistral: ["mistral/devstral-small-latest"] },
    fail: (m) => (m.startsWith("gemini/") ? new Error("Privacy guard: skip. A file this run read holds 1 key or token; it is not sent to gemini.") : undefined),
  });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { dailyCap: 5 } });
  try {
    await inbox.state(true);
    await syncAndRun(inbox);
    // Gemini's skip passes over Mistral (it may train too) to the plan's own model.
    assert.deepEqual(runs.map((r) => r.model), ["gemini/gemini-2.5-flash", "opencode-go/mimo-v2.6-flash"]);
    const t = await inbox.task("c-20261123-37");
    assert.equal(t.status, "done");
    assert.equal(t.mayTrain, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: queuing a waiting task moves it to the front", async () => {
  const { root, repo } = await setup({ "c-20261122-31": TASK("c-20261122-31", "opencode", "size: S\n"), "c-20261122-32": TASK("c-20261122-32", "opencode", "size: S\n") });
  const { coder, runs } = fakeCoder();
  const s: Record<string, unknown> = { paused: true };
  const { inbox } = inboxFor(repo, root, coder, s);
  try {
    await inbox.sync();
    await inbox.idle();
    await inbox.queueAdd("c-20261122-32", "pc");
    s.paused = false;
    await syncAndRun(inbox);
    assert.match(runs[0]?.title ?? "", /c-20261122-32/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run guard: the request budget ends a run with changes as partial (committed, pushed), and the next attempt continues from that branch", async () => {
  const { root, repo } = await setup({ "c-20261124-01": TASK("c-20261124-01", "opencode", "size: S\n") });
  const steps = Array.from({ length: 10 }, (_, i) => ({ tool: "edit", args: i }));
  const g = guardedCoder({ steps, hang: true });
  const usage = new UsageLog(join(root, "usage"));
  const { inbox } = inboxFor(repo, root, g.coder, { maxRequests: 5 }, undefined, { watchEveryMs: 5_000, usage });
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261124-01");
    assert.equal(a.status, "partial");
    assert.match(a.note ?? "", /Stopped at the request budget \(5\)\./);
    assert.equal(a.pushed, true);
    assert.match(a.branch, /^ocgo\/c-20261124-01-.*-partial$/);
    // The usage log: start, the stop (a warning with the note) and the end (partial, with the request count).
    const logged = await usage.read({ task: "c-20261124-01" });
    assert.deepEqual(logged.map((e) => e.event).slice(0, 3), ["run-start", "stop", "run-end"]);
    assert.equal(logged[1]!.level, "warning");
    assert.match(logged[1]!.why!, /request budget \(5\)/);
    assert.deepEqual([logged[2]!.numbers!.requests! >= 5, logged[2]!.numbers!.ok, logged[2]!.size], [true, 0, "S"]);
    const partial = a.branch;
    const partialSha = a.headSha;
    assert.match(await sh(repo, "log", "-1", "--format=%s", partial), /^partial: Inbox c-20261124-01/);
    // Again (the user taps Run again): the new branch starts from the partial one, so its first commit's parent is the partial head.
    const g2 = guardedCoder({ steps: [{ tool: "edit", args: "x" }], value: 77 });
    (inbox as unknown as { d: TaskInboxDeps }).d.coder = g2.coder;
    await inbox.reassign("c-20261124-01", "opencode", { again: true });
    await inbox.pumpOpencode();
    await inbox.idle();
    const b = await inbox.task("c-20261124-01");
    assert.equal(b.status, "done");
    assert.match(b.note ?? "", /^$|Continuing/);
    assert.notEqual(b.branch, partial);
    assert.equal(await sh(repo, "rev-parse", `${b.branch}~1`), partialSha);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run guard: the same step 4 times stops the run; without changes it fails with the reason", async () => {
  const { root, repo } = await setup({ "c-20261124-02": TASK("c-20261124-02", "opencode", "size: S\n") });
  const same = Array.from({ length: 6 }, () => ({ tool: "run", args: "pnpm test" }));
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: {},
    run: async ({ signal, onStep }) => {
      same.forEach((s, i) => onStep(i + 1, s)); // no file changed
      await new Promise<never>((_, rej) => signal.addEventListener("abort", () => rej(new Error("stopped")), { once: true }));
      return { text: "" };
    },
  };
  const { inbox } = inboxFor(repo, root, coder, {}, undefined, { watchEveryMs: 5_000 });
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261124-02");
    assert.equal(a.status, "failed");
    assert.match(a.note ?? "", /Stopped: the same step repeated 4 times\./);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run guard: a stall (fake clock) is rescued once by a second model, the hint is injected and logged; then the run finishes", async () => {
  const { root, repo } = await setup({ "c-20261124-03": TASK("c-20261124-03", "opencode", "size: S\n") });
  let skew = 0;
  const injected: string[] = [];
  const asked: Array<{ canTrain: boolean; prompt: string }> = [];
  // The coder stalls (the clock jumps 16 min after its first step) and waits for the hint, then ends. The jump must be
  // longer than the stall window in use: "stop what is stuck" is on by default (15 min, not the older 10), and a
  // shorter jump leaves the rest to be waited in real time.
  let hintSeen!: () => void;
  const hinted = new Promise<void>((r) => (hintSeen = r));
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: {},
    run: async ({ worktree, onStep, attach }) => {
      attach?.(async (text) => {
        injected.push(text);
        hintSeen();
      });
      writeFileSync(join(worktree, "apps", "a.ts"), "export const a = 99;\n");
      onStep(1, { tool: "read", args: "a" });
      // Let the guard see the changed file first: seen only after the jump, it would count as progress at the new time
      // and the stall would again take the whole window in real time.
      await new Promise((r) => setTimeout(r, 50));
      skew += 16 * 60_000;
      await hinted;
      return { text: "Changed apps/a.ts." };
    },
  };
  const helpers: NonNullable<TaskInboxDeps["helpers"]> = {
    ask: async (o) => {
      asked.push({ canTrain: o.canTrain, prompt: o.prompt });
      return o.system.includes("review") ? { text: '{"verdict":"ok","reasons":[]}', model: "fake-local" } : { text: "Edit apps/a.ts first.\nThen run the check.", model: "fake-local" };
    },
    look: async () => undefined,
  };
  const { inbox } = inboxFor(repo, root, coder, {}, () => Date.now() + skew, { watchEveryMs: 5, helpers });
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261124-03");
    assert.deepEqual(injected, ["Edit apps/a.ts first.\nThen run the check."]);
    assert.ok(a.watchLog?.some((l) => /^Rescued by fake-local: Edit apps\/a\.ts first\.$/.test(l.text)), JSON.stringify(a.watchLog));
    assert.equal(a.status, "done");
    assert.equal(a.review?.verdict, "ok");
    assert.equal(asked[0]!.canTrain, false); // a medium-risk task never goes to a service that may train
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run guard: the reviewer's reject turns a finished task into partial with a note; a medium-risk task never lets a training service see the diff", async () => {
  const { root, repo } = await setup({ "c-20261124-04": TASK("c-20261124-04", "opencode", "size: S\n") });
  const seen: boolean[] = [];
  const helpers: NonNullable<TaskInboxDeps["helpers"]> = {
    ask: async (o) => (seen.push(o.canTrain), { text: '{"verdict":"reject","reasons":["does not add a button"]}', model: "fake" }),
    look: async () => undefined,
  };
  const { coder } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder, { handoff: false }, undefined, { helpers });
  try {
    await syncAndRun(inbox);
    const a = await inbox.task("c-20261124-04");
    assert.equal(a.status, "partial");
    assert.match(a.note ?? "", /Reviewer: does not add a button\./);
    assert.deepEqual([a.review?.verdict, a.review?.model], ["reject", "fake"]);
    assert.deepEqual(seen, [false]); // the task is medium risk: no training service
    assert.match(a.branch, /-partial$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("handoff: a partial run is handed on with a note and continues from its branch; not to the same executor a third time", async () => {
  const { root, repo } = await setup({ "c-20261127-31": TASK("c-20261127-31", "opencode", "size: S\n") });
  const helpers: NonNullable<TaskInboxDeps["helpers"]> = { ask: async () => ({ text: '{"verdict":"reject","reasons":["half done"]}', model: "fake" }), look: async () => undefined };
  const { coder, runs } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder, {}, undefined, { helpers });
  try {
    await syncAndRun(inbox);
    for (let i = 0; i < 50 && runs.length < 2; i++) await new Promise((r) => setTimeout(r, 50));
    for (let i = 0; i < 50 && (await inbox.task("c-20261127-31")).status === "running"; i++) await new Promise((r) => setTimeout(r, 50));
    const a = await inbox.task("c-20261127-31");
    // Only OpenCode Go is set up here: it continues once, then (two stops in a row) the task stays partial.
    assert.equal(runs.length, 2);
    assert.doesNotMatch(runs[0]!.prompt, /<handoff>/);
    assert.match(runs[1]!.prompt, /^Continue this task\. [^\n]*ocgo\/c-20261127-31[^\n]*-partial/);
    assert.match(runs[1]!.prompt, /<handoff>\nHanded on from OpenCode Go[\s\S]*Done so far \(1 file, on ocgo\/[^)]*-partial\):\n- apps\/a\.ts/);
    assert.deepEqual([a.status, a.chain?.map((c) => `${c.by}:${c.status}`)], ["partial", ["opencode:partial", "opencode:partial"]]);
    assert.equal(a.handoff, undefined);
    assert.match(a.branch, /-partial$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("run guard: the safety ceiling is never below 120 minutes (an old 15-minute setting no longer kills a run)", async () => {
  const { root, repo } = await setup({ "c-20261124-05": TASK("c-20261124-05", "opencode", "size: S\nmax_minutes: 15\n") });
  let skew = 0;
  const coder: NonNullable<TaskInboxDeps["coder"]> = {
    ready: () => true,
    models: async () => ["opencode-go/mimo-v2.6-flash", "opencode-go/mimo-v2.6-pro"],
    free: {},
    run: async ({ worktree, onStep }) => {
      for (let i = 1; i <= 5; i++) {
        writeFileSync(join(worktree, "apps", "a.ts"), `export const a = ${i + 50};\n`);
        onStep(i, { tool: "edit", args: i });
        skew += 8 * 60_000; // 40 minutes in all (the old limit was 15), with progress every 8
        await new Promise((r) => setTimeout(r, 40));
      }
      return { text: "ok" };
    },
  };
  const { inbox } = inboxFor(repo, root, coder, { maxMinutes: 15 }, () => Date.now() + skew, { watchEveryMs: 5 });
  try {
    await syncAndRun(inbox);
    assert.equal((await inbox.task("c-20261124-05")).status, "done");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ghostcli: a task given to GhostCLI runs on it as its own executor (own counter, gcli/* branch), not on OpenCode Go's; a sensitive one never reaches it", async () => {
  const { root, repo } = await setup({ "c-20261126-41": TASK("c-20261126-41", "opencode"), "c-20261126-42": TASK("c-20261126-42", "opencode").replace("Add a clear button", "Rotate the API token") });
  const { coder, runs } = fakeCoder({ listed: ["opencode-go/mimo-v2.6-flash"], free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  // The quota failover is off here: this test gives the task to GhostCLI by hand (the failover test is further down).
  // GhostCLI tells its task's start and end even with "run finished" off: its end note carries no switch kind (29.11).
  const told: Array<{ title: string; kind: unknown }> = [];
  const { inbox } = inboxFor(repo, root, coder, { opencode: { enabled: true, useRelay: false, dailyCap: 0 }, failover: { enabled: false } }, () => Date.now(), { notify: (title, _b, o) => void told.push({ title, kind: (o as { kind?: unknown } | undefined)?.kind }) });
  try {
    await inbox.sync();
    await inbox.reassign("c-20261126-41", "ghostcli");
    await assert.rejects(inbox.reassign("c-20261126-42", "ghostcli"), /Not for GhostCLI/);
    await inbox.pumpGhostcli();
    await inbox.pumpOpencode();
    await inbox.idle();
    const mine = runs.filter((r) => r.title.includes("c-20261126-41"));
    assert.deepEqual(mine.map((r) => r.model), ["ghostcli/claude-opus-5-5"]);
    assert.match(mine[0]!.title, /^👻 GhostCLI · /);
    assert.ok(runs.every((r) => !r.title.includes("c-20261126-42") || !r.model.startsWith("ghostcli/")));
    const t = await inbox.task("c-20261126-41");
    assert.equal(t.status, "done");
    assert.equal(t.runBy, "ghostcli");
    assert.match(t.branch, /^gcli\//);
    assert.match(t.modelUsed ?? "", /^GhostCLI · claude-opus-5-5$/);
    const st = await inbox.state(true);
    assert.equal(st.ghostcli?.used, 1, "counted on GhostCLI");
    assert.equal(st.opencode?.used, 0, "not on OpenCode Go");
    assert.ok(told.some((n) => /GhostCLI/.test(n.title) && /התחיל/.test(n.title)), "a start note");
    const end = told.find((n) => n.title.includes("c-20261126-41"));
    assert.ok(end, "an end note");
    assert.equal(end.kind, undefined, "not held back by the run-finished switch");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("model button: an OpenCode task takes a plan/free model; a GhostCLI model moves it to GhostCLI (only when safe); Antigravity's names are refused", async () => {
  const { root, repo } = await setup({ "c-20261127-51": TASK("c-20261127-51", "opencode"), "c-20261127-52": TASK("c-20261127-52", "opencode").replace("Add a clear button", "Rotate the API token") });
  const { coder } = fakeCoder({ free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const { inbox } = inboxFor(repo, root, coder, { opencode: { enabled: false }, ghostcli: { enabled: false } });
  try {
    await inbox.sync();
    assert.equal((await inbox.setModel("c-20261127-51", "opencode-go/mimo-v2.6-pro")).model, "opencode-go/mimo-v2.6-pro");
    await assert.rejects(inbox.setModel("c-20261127-51", KNOWN_MODELS.flash), /OpenCode Go does not offer that model/);
    await assert.rejects(inbox.setModel("c-20261127-52", RELAY_PIN), /Not for GhostCLI/);
    const moved = await inbox.setModel("c-20261127-51", "ghostcli/claude-sonnet-5");
    assert.equal(moved.runBy, "ghostcli");
    assert.equal(moved.model, "ghostcli/claude-sonnet-5");
    assert.equal((await inbox.setModel("c-20261127-51", RELAY_PIN)).model, undefined, "the old mark means GhostCLI's own order");
    await assert.rejects(inbox.setModel("c-20261127-51", "opencode-go/mimo-v2.6-pro"), /GhostCLI does not offer that model/);
    assert.equal((await inbox.setModel("c-20261127-51", "")).model, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("reassign: a model the new executor does not offer is cleared (Antigravity's name does not follow the task to OpenCode)", async () => {
  const { root, repo } = await setup({ "c-20261127-53": TASK("c-20261127-53", "antigravity") });
  const { coder } = fakeCoder();
  const { inbox } = inboxFor(repo, root, coder, { opencode: { enabled: false } });
  try {
    await inbox.sync();
    assert.equal((await inbox.setModel("c-20261127-53", KNOWN_MODELS.flash)).model, KNOWN_MODELS.flash);
    assert.equal((await inbox.reassign("c-20261127-53", "opencode")).model, undefined);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("opencode: the coder gets the task's allowed and forbidden paths (its write guard refuses others when they are made)", async () => {
  const { root, repo } = await setup({ "c-20261127-54": TASK("c-20261127-54", "opencode") });
  const { coder } = fakeCoder();
  const seen: unknown[] = [];
  const run = coder.run;
  coder.run = (o) => {
    seen.push(o.paths);
    return run(o);
  };
  const { inbox } = inboxFor(repo, root, coder);
  try {
    await syncAndRun(inbox);
    const t = await inbox.task("c-20261127-54");
    assert.deepEqual(seen[0], { allowed: t.allowedPaths, forbidden: t.forbiddenPaths });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ghostcli: an old saved task (opencode + ghostcli/*) and an old task file are read as GhostCLI tasks", async () => {
  const { root, repo } = await setup({ "c-20261127-55": TASK("c-20261127-55", "opencode", "model: ghostcli/*\n") });
  const { coder } = fakeCoder({ free: { ghostcli: ["ghostcli/claude-opus-5-5"] } });
  const file = join(root, "inbox.json");
  writeFileSync(file, JSON.stringify({ tasks: [{ id: "c-20261127-56", title: "Old", executor: "opencode", runBy: "opencode", model: "ghostcli/*", status: "waiting", risk: "medium", from: "claude", base: "origin/main", allowedPaths: ["apps/**"], forbiddenPaths: [], check: "", maxMinutes: 30, maxFiles: 5, goal: "x", branch: "ocgo/c-20261127-56-old", resultWritten: false }], today: { date: "", used: 0 } }));
  const { inbox } = inboxFor(repo, root, coder, { ghostcli: { enabled: false } });
  try {
    const old = await inbox.task("c-20261127-56");
    assert.equal(old.runBy, "ghostcli");
    assert.equal(old.executor, "ghostcli");
    assert.equal(old.model, undefined);
    await inbox.sync();
    await inbox.idle();
    await inbox.pumpGhostcli();
    const t = await inbox.task("c-20261127-55");
    assert.equal(t.runBy, "ghostcli");
    assert.equal(t.model, undefined);
    assert.match((await inbox.task("c-20261127-56")).note ?? "", /GhostCLI is off/, "GhostCLI's own switch holds it, not OpenCode Go's");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ghostcli: a task's own error (not a limit) moves that task to the next model but cools no model for the other lanes (11.12)", async () => {
  const { root, repo } = await setup({ "c-20261127-58": TASK("c-20261127-58", "ghostcli") });
  const own = new Error("The edit tool failed: old_string not found.");
  const { coder, runs } = fakeCoder({ free: { ghostcli: ["ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5"] }, fail: (m) => (m === "ghostcli/claude-opus-5-5" ? own : undefined) });
  // The user's own order (with none set, Sonnet leads).
  const { inbox } = inboxFor(repo, root, coder, { ghostcli: { enabled: true, dailyCap: 300, goodHoursOnly: true, parallel: 3, models: ["ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5"] } });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    assert.deepEqual(runs.map((r) => r.model), ["ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5"]);
    const st = await inbox.state(true);
    assert.equal(st.ghostcli?.cooldowns?.["ghostcli/claude-opus-5-5"], undefined);
    assert.equal((await inbox.task("c-20261127-58")).status, "done");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ghostcli: a 429 cools that GhostCLI model only and the next one goes on; OpenCode Go's cooldowns stay untouched", async () => {
  const { root, repo } = await setup({ "c-20261127-57": TASK("c-20261127-57", "ghostcli") });
  const busy = Object.assign(new Error("429 Too Many Requests"), { retryAfterMs: 60_000 });
  const { coder, runs } = fakeCoder({ free: { ghostcli: ["ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5"] }, fail: (m) => (m === "ghostcli/claude-opus-5-5" ? busy : undefined) });
  // The user's own order (with none set, Sonnet leads).
  const { inbox } = inboxFor(repo, root, coder, { ghostcli: { enabled: true, dailyCap: 300, goodHoursOnly: true, parallel: 3, models: ["ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5"] } });
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    assert.deepEqual(runs.map((r) => r.model), ["ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5"]);
    const st = await inbox.state(true);
    assert.ok(st.ghostcli?.cooldowns?.["ghostcli/claude-opus-5-5"]);
    assert.equal(st.opencode?.cooldowns, undefined);
    assert.equal((await inbox.task("c-20261127-57")).status, "done");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});


test("restart: a run a KesherAI close cut off keeps its changes; the next run continues from them with a note (Roee 14.12)", async () => {
  const { root, repo } = await setup({ "c-20261214-91": TASK("c-20261214-91", "opencode", "size: S\n") });
  const first = guardedCoder({ steps: [{ tool: "edit", args: 1 }], hang: true, value: 5 });
  const old = inboxFor(repo, root, first.coder);
  try {
    await old.inbox.sync();
    void old.inbox.pumpOpencode();
    for (let i = 0; i < 200 && first.runs() === 0; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100));
    const cut = await old.inbox.task("c-20261214-91");
    assert.equal(cut.status, "running");
    // KesherAI starts again while the run's change is still uncommitted in its folder.
    let prompt = "";
    const second: NonNullable<TaskInboxDeps["coder"]> = { ...guardedCoder({ steps: [{ tool: "edit", args: 2 }], value: 6 }).coder };
    const run2 = second.run;
    second.run = async (o) => ((prompt = o.prompt), run2(o));
    const fresh = inboxFor(repo, root, second);
    const back = await fresh.inbox.task("c-20261214-91");
    assert.equal(back.status, "waiting");
    assert.match(back.note ?? "", /continues from what it had done/);
    await fresh.inbox.pumpOpencode();
    await fresh.inbox.idle();
    const done = await fresh.inbox.task("c-20261214-91");
    assert.match(prompt, /KesherAI restarted[\s\S]*Do not start over/);
    assert.equal(done.status, "done");
    // The new branch starts from the cut-off run's saved commit.
    assert.match(await sh(repo, "log", "--format=%s", done.branch), /wip: Inbox c-20261214-91 cut off by a KesherAI restart/);
  } finally {
    await old.inbox.stopAll().catch(() => undefined);
    rmSync(root, { recursive: true, force: true });
  }
});

test("ghostcli: with no model order set, Sonnet runs first and reasoning is low by default (12-MP)", async () => {
  const { root, repo } = await setup({ "c-20261223-60": TASK("c-20261223-60", "ghostcli") });
  const { coder, runs } = fakeCoder({ free: { ghostcli: ["ghostcli/claude-opus-5-5", "ghostcli/claude-sonnet-5"] } });
  const thinking: Array<string | undefined> = [];
  const run = coder.run;
  coder.run = (o) => (thinking.push(o.thinking), run(o));
  const { inbox } = inboxFor(repo, root, coder);
  try {
    await inbox.sync();
    await inbox.pumpGhostcli();
    await inbox.idle();
    assert.deepEqual(runs.map((r) => r.model), ["ghostcli/claude-sonnet-5"]);
    assert.deepEqual(thinking, ["low"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
