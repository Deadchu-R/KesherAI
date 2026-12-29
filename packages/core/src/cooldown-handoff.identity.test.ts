import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { readGolden, writeGolden } from "../../../tools/identity/golden.mjs";
import {
  clock, coolingDown, CooldownHandoff, EMPTY_HANDOFF, handoffGoal, isClaudeModel, localDate,
  onClaudeError, reportClaudeError, stepHandoff, withCooldown,
  type HandoffDeps, type HandoffInput, type HandoffState, type HandedTask,
} from "./cooldown-handoff.js";

const NOW = Date.UTC(2026, 10, 21, 10);
const HOUR = 3_600_000;
const WORKING = (boardId: string, title = boardId): HandedTask => ({ boardId, title, at: NOW - 1000, status: "working" });
const COOLDOWN = { until: NOW + 2 * HOUR, since: NOW - 1000, source: "manual" as const };
const cooling = (extra: Partial<HandoffState> = {}): HandoffState => ({
  ...EMPTY_HANDOFF, today: { date: localDate(NOW), used: 0 }, cooldown: COOLDOWN, ...extra,
});
const input = (extra: Partial<HandoffInput> = {}): HandoffInput => ({
  now: NOW, enabled: true, cap: 6, batch: 2,
  candidates: [
    { boardId: "t1", title: "אחד" },
    { boardId: "t2", title: "Two", inboxId: "c-1" },
    { boardId: "t3", title: "Three" },
    { boardId: "t9", title: "Agy", antigravity: true },
  ],
  boardStatus: {}, selfWork: "idle", ...extra,
});

function pureCases() {
  const active = cooling({ handed: [{ ...WORKING("old"), status: "done" }, WORKING("w")] });
  const expired = { ...COOLDOWN, until: NOW - 1 };
  const working = cooling({ phase: "working", handed: [WORKING("t1")] });
  const transitions: Array<[HandoffState, Partial<HandoffInput>]> = [
    [EMPTY_HANDOFF, {}],
    [cooling(), {}],
    [cooling(), { enabled: false }],
    [cooling(), { selfWork: "other" }],
    [working, { selfWork: "ours" }],
    [working, { boardStatus: { t1: "done" } }],
    [working, {}],
    [{ ...working, cooldown: expired }, { selfWork: "ours" }],
    [cooling({ today: { date: localDate(NOW), used: 6 } }), {}],
    [cooling({ today: { date: "2026-11-20", used: 6 } }), {}],
    [cooling(), { candidates: [{ boardId: "t9", title: "Agy", antigravity: true }] }],
    [cooling({ retryAt: NOW + 1000 }), {}],
    [cooling({ today: { date: localDate(NOW), used: 5 } }), {}],
    [cooling({ handed: [{ ...WORKING("t1"), status: "returned" }, { ...WORKING("t2"), status: "done" }] }), {}],
    [{ ...working, cooldown: expired }, { boardStatus: { t1: "done" } }],
    [working, { enabled: false, boardStatus: { t1: "blocked" }, selfWork: "other" }],
    [cooling({ retryAt: NOW }), { batch: 0, candidates: [{ boardId: "t1", title: "😀".repeat(110), inboxId: "" }] }],
    [cooling(), { candidates: [{ boardId: "t1", title: "א".repeat(200) }, { boardId: "t1", title: "ב".repeat(200) }] }],
    [cooling(), { cap: "bad" as unknown as number }],
  ];
  const signals = [
    [active, { until: NOW + HOUR, source: "error" }],
    [active, { until: NOW + 3 * HOUR, source: "error", reason: "מגבלה".repeat(90) }],
    [{ ...active, cooldown: expired }, { until: NOW + HOUR, source: "claude", reason: "" }],
    [active, { until: NOW - 5, source: "manual" }],
    [EMPTY_HANDOFF, { until: NOW + HOUR, source: "manual" }],
  ] as const;
  const reports: Array<[string | undefined, string]> = [[undefined, ""], ["local/qwen", "ignored"], ["AGENT/CLAUDE", "מגבלה"], ["claude/sonnet", "second"]];
  const received: unknown[] = [];
  try {
    onClaudeError((id, message) => received.push(["first", id, message]));
    for (const [id, message] of reports) reportClaudeError(id, message);
    onClaudeError((id, message) => received.push(["second", id, message]));
    reportClaudeError(...reports[2]);
    onClaudeError(undefined);
    reportClaudeError(...reports[2]);
  } finally {
    onClaudeError(undefined);
  }
  return [
    { op: "empty", args: [], want: EMPTY_HANDOFF },
    ...[NOW, NOW + HOUR + 30 * 60_000, -1, Date.UTC(2024, 1, 29), "bad" as unknown as number].map((ms) => ({
      op: "time", args: [ms], want: [localDate(ms), clock(ms)],
    })),
    ...[EMPTY_HANDOFF, cooling(), { ...working, cooldown: { ...COOLDOWN, until: NOW } }].map((state) => ({
      op: "cooling", args: [state, NOW], want: coolingDown(state, NOW),
    })),
    ...signals.map(([state, signal]) => ({ op: "with", args: [state, signal, NOW], want: withCooldown(state, signal, NOW) })),
    ...transitions.map(([state, extra]) => ({ op: "step", args: [state, input(extra)], want: stepHandoff(state, input(extra)) })),
    ...[[WORKING("t1", "משימה"), WORKING("t2")], []].map((tasks) => ({
      op: "goal", args: [tasks, NOW + HOUR], want: handoffGoal(tasks, NOW + HOUR),
    })),
    ...["agent/claude", "anthropic/claude-opus", "CLAUDE-sonnet", "claude/haiku", "lmstudio/qwen", "", undefined].map((model) => ({
      op: "model", args: [model ?? null], want: isClaudeModel(model),
    })),
    { op: "listener", args: [reports, 2], want: received },
  ];
}

type Board = Awaited<ReturnType<HandoffDeps["board"]>>;
type ScriptStep =
  | ["tick" | "restart" | "view" | "clear" | "file"]
  | ["now", number]
  | ["status", number, Board[number]["status"]]
  | ["set", number, "manual" | "claude" | "error", string?]
  | ["error", string, string];

interface Scenario {
  board: Board;
  inbox: Awaited<ReturnType<HandoffDeps["inbox"]>>;
  fail?: string;
  settings: ReturnType<HandoffDeps["settings"]>;
  script: ScriptStep[];
  raw?: string;
}

async function runScenario(file: string, scenario: Scenario) {
  const board = scenario.board.map((row) => ({ ...row }));
  const effects: unknown[] = [];
  const results: unknown[] = [];
  let now = NOW;
  let run: Awaited<ReturnType<HandoffDeps["selfWork"]>> = { running: false };
  const deps: HandoffDeps = {
    file,
    now: () => now,
    settings: () => scenario.settings,
    board: async () => board,
    inbox: async () => scenario.inbox,
    selfWork: async () => run,
    startSelfWork: async (options) => {
      effects.push(["start", options]);
      if (scenario.fail) throw new Error(scenario.fail);
      run = { running: true, goal: options.goal };
    },
    stopSelfWork: async () => {
      effects.push(["stop"]);
      run = { running: false, goal: run.goal };
    },
    mark: async (task, local) => void effects.push(["mark", { ...task }, local]),
    notify: async (title, body) => void effects.push(["notify", title, body]),
  };
  if (scenario.raw !== undefined) {
    await writeFile(file, scenario.raw);
  }
  let runner = new CooldownHandoff(deps);
  for (const step of scenario.script) {
    switch (step[0]) {
      case "tick": results.push(await runner.tick()); break;
      case "restart": runner = new CooldownHandoff(deps); break;
      case "view": results.push(await runner.view()); break;
      case "clear": await runner.clear(); break;
      case "file": results.push(await readFile(file, "utf8")); break;
      case "now": now = step[1]; break;
      case "status": board[step[1]]!.status = step[2]; break;
      case "set": await runner.set(step[1], step[2], step[3]); break;
      case "error": results.push(await runner.noteError(step[1], step[2])); break;
    }
  }
  return { results, effects };
}

test("cooldown handoff identity with Rust", async () => {
  const oldTz = process.env.TZ;
  process.env.TZ = "UTC";
  await mkdir(".kesher-tmp", { recursive: true });
  const dir = await mkdtemp(join(".kesher-tmp", "cooldown-"));
  try {
    const cases: unknown[] = pureCases();
    const settings = { enabled: true, repo: "demo-project", check: "test", dailyCap: 6, batch: 3 };
    const board: Board = [
      { id: "t1", title: "אחד", status: "open", localOk: true },
      { id: "t2", title: "Two", status: "open", localOk: true },
      { id: "t3", title: "Big", status: "open" },
      { id: "t4", title: "Fable", status: "open", localOk: true, category: "fable" },
      { id: "t5", title: "Agy", status: "open", localOk: true },
    ];
    const scenarios: Scenario[] = [
      {
        board, settings, inbox: [{ id: "c-5", boardId: "t5", runBy: "antigravity", status: "queued" }],
        script: [["tick"], ["set", NOW + HOUR, "claude"], ["file"], ["restart"], ["tick"], ["view"],
          ["status", 0, "done"], ["now", NOW + HOUR + 1], ["tick"], ["view"], ["file"]],
      },
      {
        board: [board[0]!, { ...board[1]!, status: "claimed" }], settings, fail: "The drive is full. אין מקום.",
        inbox: [{ id: "c-1", boardId: "t1", runBy: "opus", status: "queued" }],
        script: [["set", NOW + HOUR, "manual"], ["view"], ["tick"], ["file"], ["now", NOW + 30 * 60_000],
          ["status", 1, "open"], ["tick"], ["view"]],
      },
      {
        board: [], settings: { ...settings, enabled: false, repo: "" }, inbox: [], raw: "not JSON",
        script: [["error", "local/qwen", "rate limit"], ["error", "agent/claude", "network down"],
          ["error", "anthropic/claude", "Usage limit reached, try again in 2h 30m"], ["view"], ["clear"], ["view"]],
      },
      {
        board: [], settings, inbox: [],
        raw: JSON.stringify({ phase: false, handed: "wrong type", today: null, cooldown: { until: "soon" }, retryAt: "later" }),
        script: [["view"], ["tick"], ["error", "claude-sonnet", "429 resource exhausted"], ["view"]],
      },
    ];
    for (const [index, scenario] of scenarios.entries()) {
      cases.push({ op: "runner", args: [NOW, scenario], want: await runScenario(join(dir, `${index}.json`), scenario) });
    }
    if (process.env.KESHER_GOLDEN_WRITE === "1") writeGolden("cooldown_handoff", cases);
    assert.deepEqual(readGolden("cooldown_handoff").map((row: unknown) => JSON.stringify(row)), cases.map((row) => JSON.stringify(row)));
  } finally {
    if (oldTz === undefined) delete process.env.TZ;
    else process.env.TZ = oldTz;
    await rm(dir, { recursive: true, force: true });
  }
});
