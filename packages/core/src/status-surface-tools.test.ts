import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTONOMY_DEFAULTS, FAILOVER_DEFAULTS, type AutonomyPr, type AutonomyView } from "@kesher/shared";
import { agentBoardText, autonomyText, deviceTargetText, dispatcherText, limitFallbackText, scheduleText, staleMoveText, statusSurfaceTools, updatesText } from "./status-surface-tools.js";

const DAY = 86_400_000;

test("the updates text names the version and a recent rollback only", () => {
  const r = { from: "0.6.9", to: "0.6.8", at: 0, reason: "did not start", reinstalled: true };
  assert.match(updatesText({ version: "0.6.8", commit: "abc" }, { bad: ["0.6.9"], lastRollback: r }, DAY), /v0\.6\.8 \(abc\)[\s\S]*0\.6\.9 → 0\.6\.8[\s\S]*Skipped versions: 0\.6\.9/);
  assert.match(updatesText({ version: "0.6.8" }, { bad: [], lastRollback: r }, 15 * DAY), /No rollback in the last 14 days/);
  assert.match(updatesText({ version: "0.6.8" }, undefined, 0), /No rollback/);
});

test("the autonomy text has the four counts, the rule and the release", () => {
  const prs = [{ stage: "needs-roee", ci: "success", why: ["no review"] }, { stage: "watching", ci: "pending", why: [] }, { stage: "merged", ci: "success", why: [] }] as AutonomyPr[];
  const v: AutonomyView = { settings: { ...AUTONOMY_DEFAULTS, autoMerge: true }, prs, mergedSinceRelease: 1, releaseHold: "0.6.9 rolled back" };
  const t = autonomyText(v);
  assert.match(t, /2 open, 1 CI running, 1 merged, 1 waiting for you/);
  assert.match(t, /≤8 files and ≤300 lines/);
  assert.match(t, /Self-release: dry-run \(on hold: 0\.6\.9 rolled back\)/);
  assert.match(autonomyText({ ...v, settings: { ...AUTONOMY_DEFAULTS, autoMerge: false } }), /Auto-merge: off/);
  const policy = { file: ".kesher/automerge.yml", maxFiles: 5, maxLines: 150, allowedPaths: ["docs/"], forbiddenPaths: [] };
  assert.match(autonomyText({ ...v, policy }), /Repository policy \.kesher\/automerge\.yml: ≤5 files, ≤150 lines, only in docs\/ \(the stricter/);
  assert.match(autonomyText({ ...v, policy: { ...policy, error: "bad" } }), /could not be read \(bad\)/);
  assert.doesNotMatch(t, /Repository policy/);
});

test("the stale-move text: off, the default 12 h, and the history line", () => {
  assert.match(staleMoveText({ moveStaleHours: 0 }), /off/);
  assert.match(staleMoveText({}), /over 12 h go, in order, to: GhostCLI → Another available agent → Claude \(lead\)\..+History line: "moved after 12 h without Run → GhostCLI"/);
  assert.match(staleMoveText({ staleChain: ["claude", "auto"] }), /to: Claude \(lead\) → Another available agent\..+→ Claude \(lead\)"/);
});

test("the dispatcher text: off, on with defaults, the small model and the game rule", () => {
  assert.match(dispatcherText({ dispatch: { on: false } }), /off: the queue keeps the order/);
  const on = dispatcherText({});
  assert.match(on, /is on: queue order/);
  assert.match(on, /Exploration: 30%/);
  assert.match(on, /No small model/);
  assert.match(on, /pauses while a game runs/);
  const m = dispatcherText({ dispatch: { model: "qwen-2b.gguf", threads: 6 }, notWhileGame: false });
  assert.match(m, /qwen-2b\.gguf \(6 threads\)/);
  assert.match(m, /keeps going while a game runs/);
});

test("each tool opens its own surface and is read only", async () => {
  const tools = statusSurfaceTools({ version: async () => ({ version: "1.0.0" }), guard: () => undefined, autonomy: () => undefined, inbox: () => ({ moveStaleHours: 3 }), ownTailnet: () => "tail1234.ts.net", now: () => 42 });
  assert.deepEqual(tools.map((t) => [t.spec.name, t.risk]), [["my_screen", "read"], ["app_update_status", "read"], ["autonomy_status", "read"], ["stale_move_status", "read"], ["limit_fallback_status", "read"], ["dispatcher_status", "read"], ["agent_board_status", "read"], ["task_sensitivity_status", "read"], ["task_review_status", "read"], ["logs_status", "read"], ["own_network_status", "read"], ["processor_status", "read"], ["device_target_status", "read"], ["schedule_status", "read"], ["computer_help_status", "read"], ["question_box", "read"]]);
  const out = await Promise.all(tools.map((t) => t.run({}, {} as never)));
  assert.deepEqual(out.map((o) => o.surface), [{ kind: "my-screen", data: { at: 42 } }, { kind: "app-updates", data: { at: 42 } }, { kind: "autonomy", data: { at: 42 } }, { kind: "stale-move", data: { at: 42 } }, { kind: "limit-fallback", data: { at: 42 } }, { kind: "dispatcher", data: { at: 42 } }, { kind: "agent-board", data: { at: 42 } }, { kind: "task-sensitivity", data: { at: 42 } }, undefined, { kind: "logs", data: { at: 42 } }, { kind: "own-network", data: { at: 42 } }, { kind: "processor", data: { at: 42 } }, { kind: "device-target", data: { at: 42, job: "image" } }, { kind: "schedule", data: { at: 42 } }, { kind: "computer-help", data: { at: 42 } }, { kind: "question-box", data: { at: 42 } }]);
  assert.match(out[10]!.output, /tail1234\.ts\.net/);
  assert.equal(out[2]!.output, "The autonomy loop is not running.");
});

test("agent_board_status reads the tasks: counts, who waits for the person, and the files two tasks share", async () => {
  const task = (id: string, status: string, allowedPaths: string[]) => ({ id, title: `T ${id}`, status, allowedPaths });
  const tools = statusSurfaceTools({ version: async () => ({ version: "1" }), guard: () => undefined, autonomy: () => undefined, inbox: () => ({}), now: () => 5, tasks: async () => [task("a", "needs-approval", ["apps/**"]), task("b", "running", ["apps/web/**"]), task("c", "done", [])] });
  const out = await tools.find((x) => x.spec.name === "agent_board_status")!.run({}, {} as never);
  assert.deepEqual(out.surface, { kind: "agent-board", data: { at: 5 } });
  assert.match(out.output, /1 working, 1 waiting for you, 0 queued, 0 failed, 1 done/);
  assert.match(out.output, /- a T a: waits for you \(asks you to approve a step\)/);
  assert.match(out.output, /- a and b may change the same files: apps\/\*\* ~ apps\/web\/\*\*/);
  const none = statusSurfaceTools({ version: async () => ({ version: "1" }), guard: () => undefined, autonomy: () => undefined, inbox: () => ({}) });
  assert.match((await none.find((x) => x.spec.name === "agent_board_status")!.run({}, {} as never)).output, /0 working, 0 waiting for you/);
  assert.equal(agentBoardText({ counts: { working: 0, "needs-you": 0, done: 0, failed: 0, queued: 0, idle: 0 }, rows: [], overlaps: [] }).split("\n").length, 1);
});

test("task_sensitivity_status lists the open tasks of a kind in category order, with the matched words", async () => {
  const sens = { level: "sensitive", reasons: ["word: token"] };
  const task = (id: string, status: string, category: string, sensitivity: unknown) => ({ id, title: `T ${id}`, status, category, allowedPaths: [], sensitivity });
  const tools = statusSurfaceTools({ version: async () => ({ version: "1" }), guard: () => undefined, autonomy: () => undefined, inbox: () => ({}), now: () => 9, tasks: async () => [task("a", "waiting", "5", sens), task("b", "waiting", "0a", { level: "clean", reasons: [] }), task("c", "queued", "0a", sens), task("d", "done", "0a", sens)] as never });
  const tool = tools.find((x) => x.spec.name === "task_sensitivity_status")!;
  const out = await tool.run({}, {} as never);
  assert.deepEqual(out.surface, { kind: "task-sensitivity", data: { at: 9 } });
  assert.match(out.output, /^Tasks: 3 sensitive, 1 clean\./);
  assert.ok(out.output.indexOf("c [0a]") < out.output.indexOf("a [5]"), "category order");
  assert.ok(!out.output.includes("d [0a]"), "an ended task is not listed");
  assert.match(out.output, /c \[0a\] T c \(token\)/);
  assert.match((await tool.run({ filter: "clean" }, {} as never)).output, /b \[0a\]/);
});

test("device_target_status says where heavy work goes and why", async () => {
  const here = { ramMb: 16384, vramMb: 4096, battery: true, power: "battery" as const };
  const tools = statusSurfaceTools({ version: async () => ({ version: "1" }), guard: () => undefined, autonomy: () => undefined, inbox: () => ({}), now: () => 7, deviceTarget: async () => ({ target: "peer", reason: "battery", heavy: true, id: "pc", name: "Desk-PC", here, me: "Laptop" }) });
  const t = tools.find((x) => x.spec.name === "device_target_status")!;
  const out = await t.run({ kind: "video" }, {} as never);
  assert.deepEqual(out.surface, { kind: "device-target", data: { at: 7, job: "video" } });
  assert.match(deviceTargetText("image", { target: "peer", reason: "battery", heavy: true, name: "Desk-PC", here, me: "Laptop" }), /goes to Desk-PC because this computer is on battery[\s\S]*laptop, on battery/);
  assert.match(deviceTargetText("chat", { target: "here", reason: "light", heavy: false, here: { ramMb: 65536 }, me: "PC" }), /light chat job runs here on PC/);
  // A bad kind falls back to image; no router: plain text, still the card.
  const none = statusSurfaceTools({ version: async () => ({ version: "1" }), guard: () => undefined, autonomy: () => undefined, inbox: () => ({}), now: () => 1 }).find((x) => x.spec.name === "device_target_status")!;
  const o2 = await none.run({ kind: "rm -rf" }, {} as never);
  assert.equal(o2.output, "My devices is not running here.");
  assert.deepEqual(o2.surface, { kind: "device-target", data: { at: 1, job: "image" } });
});

test("the schedule text: off, the old one-window shape, and a weekly row", () => {
  const at = new Date(2026, 11, 8, 12, 0).getTime(); // a Tuesday noon
  assert.match(scheduleText({}, at), /are off/);
  assert.match(scheduleText({ autonomousHours: { enabled: true, from: "23:00", to: "08:00" } }, at), /Sun,Mon,Tue,Wed,Thu,Fri,Sat 23:00-08:00\. Not active now; starts today at 23:00\./);
  const row = { id: "a", enabled: true, days: [2], from: "09:00", to: "17:00" };
  assert.match(scheduleText({ autonomousHours: { enabled: true, rows: [row] } }, at), /Active now until 17:00\./);
  assert.match(scheduleText({ autonomousHours: { enabled: true, rows: [] } }, at), /Rows: none\. Never active\./);
});

test("device_target_status reads this chat's computer choice and says a refused one", async () => {
  const here = { ramMb: 65536, vramMb: 24576, power: "ac" as const, game: true };
  const asked: Array<string | undefined> = [];
  const tools = statusSurfaceTools({ version: async () => ({ version: "1" }), guard: () => undefined, autonomy: () => undefined, inbox: () => ({}), now: () => 7, deviceTarget: async (_job, runOn) => (asked.push(runOn), { target: "none", reason: "game", heavy: true, refused: "game-running", here, me: "PC" }) });
  const t = tools.find((x) => x.spec.name === "device_target_status")!;
  const ctx = { signal: new AbortController().signal, recordChange: () => undefined };
  const r = await t.run({}, { ...ctx, runOn: "here" });
  assert.deepEqual(asked, ["here"]);
  assert.match(r.output, /a game is running on this computer/);
  assert.match(r.output, /set to this computer but that was refused \(game-running\)/);
  await t.run({}, ctx);
  assert.equal(asked[1], undefined);
  assert.match((await t.run({}, ctx)).output, /This chat is on auto/);
});

test("schedule_status shows the update hours and the quiet hours by `which`", async () => {
  const night = { enabled: true, rows: [{ id: "r1", enabled: true, days: [0, 1, 2, 3, 4, 5, 6], from: "23:00", to: "08:00" }] };
  const tools = statusSurfaceTools({ version: async () => ({ version: "1" }), guard: () => undefined, autonomy: () => undefined, inbox: () => ({ updateHours: night }), quietHours: () => undefined, now: () => 42 });
  const tool = tools.find((t) => t.spec.name === "schedule_status")!;
  const up = await tool.run({ which: "updates" }, {} as never);
  assert.match(up.output, /^Update hours are on/);
  assert.deepEqual(up.surface, { kind: "schedule", data: { at: 42, which: "updates" } });
  const quiet = await tool.run({ which: "quiet" }, {} as never);
  assert.match(quiet.output, /^Quiet hours are off: the phone and watch get every notification/);
  assert.deepEqual(quiet.surface, { kind: "schedule", data: { at: 42, which: "quiet" } });
  const auto = await tool.run({ which: "nonsense" }, {} as never);
  assert.match(auto.output, /^Autonomous work hours are off/);
  assert.deepEqual(auto.surface, { kind: "schedule", data: { at: 42 } });
});

test("task_review_status: files and counts as text, the card's task id as data, no diff text, a bad id refused", async () => {
  const review = { id: "c-1", title: "T", branch: "agy/c-1-x", base: "main", files: [{ path: "a.ts", status: "modified", added: 2, removed: 1, binary: false, patch: "@@ SECRET-DIFF" }], totalFiles: 1, truncated: false, added: 2, removed: 1, source: "git", actions: { approve: true, reject: true, changes: false } } as const;
  const tools = statusSurfaceTools({ version: async () => ({ version: "1" }), guard: () => undefined, autonomy: () => undefined, inbox: () => ({}), now: () => 7, review: async (id) => { if (id !== "c-1") throw new Error("no task"); return review as never; } });
  const tool = tools.find((x) => x.spec.name === "task_review_status")!;
  const ok = await tool.run({ task_id: "c-1" }, {} as never);
  assert.deepEqual(ok.surface, { kind: "task-review", data: { at: 7, taskId: "c-1" } });
  assert.match(ok.output, /1 files, \+2 -1/);
  assert.match(ok.output, /- a\.ts: \+2 -1 \(modified\)/);
  assert.match(ok.output, /Only the owner answers/);
  assert.ok(!ok.output.includes("SECRET-DIFF"));
  assert.equal((await tool.run({ task_id: "../x" }, {} as never)).surface, undefined);
  assert.equal((await tool.run({ task_id: "zz" }, {} as never)).surface, undefined);
});

test("limit_fallback_status: the switch, the order and who waits for a reset", async () => {
  const row = { provider: "ghostcli", name: "GhostCLI", kind: "quota" as const, until: Date.UTC(2026, 11, 9, 18, 0), estimated: false };
  const text = limitFallbackText({}, [row]);
  assert.match(text, /GhostCLI \(quota limit, not before 2026-12-09T18:00Z\)/);
  assert.match(text, /no account is rotated/);
  assert.match(limitFallbackText({ failover: { ...FAILOVER_DEFAULTS, enabled: false } }, []), /is off/);
  assert.match(limitFallbackText({}, []), /Waiting for a reset: none/);
});

test("computer_help_status: says when the PC was down and the owner's options, and never offers to touch Windows", async () => {
  const rec = { from: "2026-12-09T01:28:00.000Z", to: "2026-12-09T08:47:00.000Z", kind: "signin-wait" as const, bootAt: "2026-12-09T01:31:00.000Z", waitedMin: 436 };
  const tool = (downtime: () => (typeof rec)[]) => statusSurfaceTools({ version: async () => ({ version: "1" }), guard: () => undefined, autonomy: () => undefined, inbox: () => ({}), now: () => 7, downtime }).find((t) => t.spec.name === "computer_help_status")!;
  const down = await tool(() => [rec]).run({}, {} as never);
  assert.match(down.output, /The PC was down/);
  assert.match(down.output, /sign-in screen/);
  assert.match(down.output, /never stores or types a Windows password and never changes these settings/);
  assert.deepEqual(down.surface, { kind: "computer-help", data: { at: 7 } });
  const calm = await tool(() => []).run({}, {} as never);
  assert.equal(calm.output, "No downtime recorded lately.");
});
