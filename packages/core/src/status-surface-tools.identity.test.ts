import assert from "node:assert/strict";
import { test } from "node:test";
import { AUTONOMY_DEFAULTS } from "@kesher/shared";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  agentBoardText, autonomyText, computerHelpText, deviceTargetText, dispatcherText,
  limitFallbackText, reviewText, scheduleText, scheduleTextOf, staleMoveText,
  statusSurfaceTools, updatesText, type StatusSurfaceDeps,
} from "./status-surface-tools.js";

test("status surfaces match the Rust golden fixture in wire order", async () => {
  const previousZone = process.env.TZ;
  process.env.TZ = "Etc/UTC";
  try {
    const cases: { op: string; args: unknown[]; out: unknown }[] = [];
    function add<A extends unknown[]>(op: string, fn: (...args: A) => string, ...args: A) {
      cases.push({ op, args, out: fn(...args) });
    }

    const day = 86_400_000;
    const rollback = { from: "0.6.9", to: "0.6.8", at: 0, reason: "לא הופעל", reinstalled: true };
    add("updates", updatesText, { version: "0.6.8", commit: "abc" }, { bad: ["0.6.9"], lastRollback: rollback }, day);
    add("updates", updatesText, { version: "0.6.8" }, { bad: [], lastRollback: rollback }, 14 * day);
    add("updates", updatesText, { version: "0.6.8", commit: "" }, undefined, 0);
    add("updates", updatesText, { version: "0.6.8" }, { bad: [], lastRollback: { ...rollback, at: -1 } }, 0);

    const view: Parameters<typeof autonomyText>[0] = {
      settings: { ...AUTONOMY_DEFAULTS, autoMerge: true },
      prs: [
        { stage: "needs-roee", ci: "success", why: ["no review"], stale: true },
        { stage: "watching", ci: "pending", why: [] },
        { stage: "merged", ci: "success", why: [] },
        { stage: "closed", ci: "pending", why: [] },
      ] as Parameters<typeof autonomyText>[0]["prs"],
      mergedSinceRelease: 1,
      releaseHold: "0.6.9 rolled back",
    };
    const policy = { file: "automerge.yml", maxFiles: 5, maxLines: 150, allowedPaths: ["docs/", "a", "b", "c", "d"], forbiddenPaths: ["private/"] };
    add("autonomy", autonomyText, view);
    add("autonomy", autonomyText, { ...view, policy, blocked: "ממתין", plan: { from: "1", version: "2", prs: [] } as never });
    add("autonomy", autonomyText, { ...view, prs: [], settings: { ...view.settings, autoMerge: false }, policy: { ...policy, error: "bad" } });

    for (const inbox of [{}, { moveStaleHours: 0 }, { staleChain: ["claude", "auto"] }, { staleChain: [] },
      { staleChain: "opencode", moveStaleHours: "200" }, { moveStaleHours: {} }, { failover: { code: ["antigravity", "local"] } }]) {
      add("stale", staleMoveText, inbox as never);
    }
    const limit = { provider: "ghostcli", name: "GhostCLI", kind: "quota", until: Date.UTC(2026, 11, 9, 18), estimated: false } as const;
    add("limit", limitFallbackText, {}, [limit, { ...limit, name: "מודל", estimated: true }]);
    add("limit", limitFallbackText, { failover: { enabled: false } } as never, []);
    add("limit", limitFallbackText, { failover: { code: ["local", "bad", "local"] } } as never, []);

    for (const inbox of [{}, { dispatch: { on: false } }, { dispatch: { model: "qwen-2b.gguf", threads: 6 }, notWhileGame: false },
      { dispatch: { model: "מודל.gguf", threads: "bad", exploration: "0.125" } },
      { dispatch: { model: "a.gguf\n", exploration: null, threads: 50 } },
      { dispatch: { model: "a.gguf", exploration: -1, threads: 50 } }]) {
      add("dispatcher", dispatcherText, inbox as never);
    }

    const at = Date.UTC(2026, 11, 8, 12);
    const night = { enabled: true, from: "23:00", to: "08:00" };
    const row = { id: "a", enabled: true, days: [2], from: "09:00", to: "17:00" };
    add("schedule", scheduleText, {}, at);
    add("schedule", scheduleText, { autonomousHours: night }, at);
    add("schedule", scheduleText, { autonomousHours: { enabled: true, rows: [row] } } as never, at);
    add("schedule", scheduleText, { autonomousHours: { enabled: true, rows: [] } }, at);
    add("scheduleOf", scheduleTextOf, 42, at, "quiet");
    add("scheduleOf", scheduleTextOf, { enabled: true, rows: [
      { ...row, days: [4, 3, 4], from: "20:00", to: "20:00" },
      { ...row, days: [], enabled: false }, { ...row, days: ["2"] }, { ...row, from: "25:00" },
    ] }, at, "unload");
    add("scheduleOf", scheduleTextOf, { enabled: true, rows: [{ ...row, days: [], to: "09:00" }] }, at, "updates");
    add("scheduleOf", scheduleTextOf, { enabled: true, rows: [{ ...row, days: [1], from: "23:00", to: "14:00" }] }, at, "quiet");
    add("scheduleOf", scheduleTextOf, { enabled: true, rows: [{ ...row, days: [5] }] }, at, "updates");
    add("scheduleOf", scheduleTextOf, { enabled: true, rows: [{ ...row, days: [2], from: "23:00", to: "08:00" }] }, at + 12 * 3_600_000 - 60_000, "updates");
    process.env.TZ = "Etc/GMT-2";
    cases.push({
      op: "scheduleOf",
      args: [{ enabled: true, rows: [row] }, at + 2 * 3_600_000, "quiet", 120],
      out: scheduleTextOf({ enabled: true, rows: [row] }, at + 2 * 3_600_000, "quiet"),
    });
    process.env.TZ = "Etc/UTC";

    add("board", agentBoardText, { counts: { working: 0, "needs-you": 0, done: 0, failed: 0, queued: 0, idle: 0 }, rows: [], overlaps: [] });
    add("board", agentBoardText, {
      counts: { working: 0, "needs-you": 1, done: 0, failed: 0, queued: 0, idle: 0 },
      rows: [{ id: "a", title: "בדיקה", state: "needs-you", reason: "approval" }],
      overlaps: [{ a: "a", b: "b", where: ["src/** ~ src/a.ts", "app/** ~ app/b.ts"] }],
    });

    const review = {
      id: "c-1", title: "בדיקה", branch: "task/c-1", base: "main",
      files: [{ path: "a.ts", status: "modified", added: 2, removed: 1, binary: false, patch: "@@ sample diff" }],
      totalFiles: 1, truncated: false, added: 2, removed: 1, source: "git",
      actions: { approve: true, reject: true, changes: false },
    };
    add("review", reviewText, review as never);
    add("review", reviewText, { ...review, files: Array.from({ length: 31 }, (_, i) => ({ path: "file-" + i, binary: true, status: "added" })), totalFiles: 31, truncated: true, decision: { decision: "approve" } } as never);
    add("review", reviewText, { ...review, files: [], actions: {} } as never);

    const peer = { target: "peer", reason: "battery", heavy: true, id: "desk", name: "Desk-PC", here: { ramMb: 16384, vramMb: 4096, battery: true, power: "battery" }, me: "Laptop" } as const;
    const refused = { target: "none", reason: "game", heavy: true, refused: "game-running", here: { ramMb: 65536, vramMb: 24576, power: "ac" }, me: "PC" } as const;
    add("device", deviceTargetText, "image", peer, undefined);
    add("device", deviceTargetText, "chat", { target: "here", reason: "light", heavy: false, here: { ramMb: 65536 }, me: "PC" }, undefined);
    add("device", deviceTargetText, "video", refused, "here");
    add("device", deviceTargetText, "3d", { ...peer, name: undefined, reason: "low-vram", here: { vramMb: 1280, ramMb: 10752 }, me: "מחשב" } as never, "device-desk");

    const downtime = { from: "2026-12-09T01:28:00.000Z", to: "2026-12-09T08:47:00.000Z", kind: "signin-wait", bootAt: "2026-12-09T01:31:00.000Z", waitedMin: 436 } as const;
    add("computer", computerHelpText, [], 7);
    add("computer", computerHelpText, [downtime], 7);
    add("computer", computerHelpText, [{ ...downtime, kind: "restart" }], Date.UTC(2026, 11, 9, 10));
    add("computer", computerHelpText, [{ ...downtime, kind: "closed", from: downtime.to }], 7);
    add("computer", computerHelpText, [{ ...downtime, kind: "unknown" }], 7);

    const sens = { level: "sensitive", reasons: ["word: sample"] };
    const tasks = [
      { id: "a", title: "בדיקה", status: "needs-approval", allowedPaths: ["./apps/**"], category: "5", sensitivity: sens },
      { id: "b", title: "T b", status: "running", allowedPaths: ["apps/web/**"], category: "0a" },
      { id: "c", title: "T c", status: "queued", category: "0a", sensitivity: sens, runAsk: { until: 100 } },
      { id: "d", title: "T d", status: "done", category: "0a", sensitivity: sens },
      { id: "e", title: "T e", status: "waiting", allowedPaths: ["apps/desktop/**"], forbiddenPaths: ["apps/desktop/**"], sensitivity: { level: "sensitive", reasons: [12] } },
    ];
    type Snapshot = {
      at: number;
      inbox: unknown;
      version: { version: string };
      tailnet?: string;
      tasks?: unknown[];
      review?: unknown;
      target?: unknown;
      downtime?: unknown[];
      limits?: unknown[];
      autonomy?: unknown;
      unload?: unknown;
    };
    function tools(s: Snapshot) {
      return statusSurfaceTools({
        now: () => s.at,
        version: async () => s.version,
        guard: () => undefined,
        autonomy: () => s.autonomy === undefined ? undefined : Promise.resolve(s.autonomy as never),
        inbox: () => s.inbox as never,
        ownTailnet: () => s.tailnet,
        tasks: async () => (s.tasks ?? []) as never,
        limits: () => (s.limits ?? []) as never,
        review: s.review === undefined ? undefined : async (id) => {
          if (id !== "c-1") throw new Error("no task");
          return s.review as never;
        },
        deviceTarget: s.target === undefined ? undefined : async () => s.target as never,
        downtime: () => (s.downtime ?? []) as never,
        unloadHours: () => s.unload,
      } as StatusSurfaceDeps);
    }
    async function run(snapshot: Snapshot, name: string, input: unknown, runOn?: unknown) {
      const tool = tools(snapshot).find((t) => t.spec.name === name)!;
      cases.push({ op: "tool", args: [snapshot, name, input, runOn], out: await tool.run(input, { runOn } as never) });
    }
    const basic = { at: 42, version: { version: "1.0.0" }, inbox: { moveStaleHours: 3 }, tailnet: "example.ts.net" };
    const all = tools(basic);
    cases.push({ op: "descriptors", args: [], out: all.map(({ risk, spec }) => ({ risk, spec })) });
    for (const { spec } of all) await run(basic, spec.name, {});

    const full = { at: 7, version: { version: "1" }, inbox: { updateHours: night }, tasks, review, target: refused, downtime: [downtime], limits: [limit], autonomy: view, unload: night };
    await run(full, "agent_board_status", {});
    for (const filter of [undefined, "clean", "all", 9]) await run(full, "task_sensitivity_status", { filter });
    for (const task_id of ["c-1", "../x", "zz", "א", 12, "a\n"]) await run(full, "task_review_status", { task_id });
    await run(basic, "task_review_status", { task_id: "c-1" });
    await run(basic, "device_target_status", { kind: "wrong" });
    await run({ ...full, target: peer }, "device_target_status", { kind: "video" });
    for (const choice of ["here", undefined, "device-desk", "device-א", 17]) await run(full, "device_target_status", {}, choice);
    for (const which of ["updates", "quiet", "unload", "nonsense"]) await run(full, "schedule_status", { which });
    for (const name of ["computer_help_status", "limit_fallback_status", "own_network_status", "autonomy_status"]) await run(full, name, {});

    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("status_surface_tools", cases);
    assert.deepEqual(readGolden("status_surface_tools").map((c: unknown) => JSON.stringify(c)), cases.map((c) => JSON.stringify(c)));
  } finally {
    if (previousZone === undefined) delete process.env.TZ;
    else process.env.TZ = previousZone;
  }
});
