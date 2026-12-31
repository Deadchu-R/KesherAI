import { CODEX_DEFAULTS, type AutonomyPr, type AutonomySettings } from "@kesher/shared";
import type { IdleState } from "./night-build.js";
import type { Schedule } from "./routines.js";
import { INBOX_DEFAULTS } from "./task-inbox.js";
import type { LoopInput, LoopState, StandingDueInput } from "./work-loop.js";

export const minute = 60_000;
export const morning = new Date(2025, 0, 15, 10).getTime();
export const evening = new Date(2025, 0, 15, 21).getTime();
export const night = new Date(2025, 0, 15, 23).getTime();
const midnight = new Date(2025, 0, 16).getTime();
const quotaEnd = morning + minute;

const activeLoop: LoopInput = {
  on: true, inboxOn: true, families: ["sample"], capReached: false, now: morning,
};

export const workLoopStates = [
  { name: "available", input: activeLoop, expected: { state: "running" } },
  {
    name: "daily cap reached",
    input: { ...activeLoop, capReached: true },
    expected: { state: "paused", why: "cap", until: midnight },
  },
  {
    name: "quota failure still in effect",
    input: { ...activeLoop, quotaUntil: quotaEnd },
    expected: { state: "paused", why: "quota", until: quotaEnd },
  },
  {
    name: "quota opens again at its deadline",
    input: { ...activeLoop, quotaUntil: quotaEnd, now: quotaEnd },
    expected: { state: "running" },
  },
] satisfies Array<{ name: string; input: LoopInput; expected: LoopState }>;

const idleLoop: StandingDueInput = { running: true, backlogEmpty: true, idle: true, now: morning };

export const standingWork = [
  { name: "backlog has work", input: { ...idleLoop, backlogEmpty: false }, expected: false },
  { name: "no work and idle", input: idleLoop, expected: true },
  { name: "already offered today", input: { ...idleLoop, lastDay: "2025-01-15" }, expected: false },
];

export const summaryChecks = [
  { now: morning, expected: false },
  { now: evening, expected: true },
  { now: evening, lastDay: "2025-01-15", expected: false },
];

export const releaseSettings: Pick<AutonomySettings, "release" | "releaseAfter" | "releaseHours"> = {
  release: "dry-run", releaseAfter: 3, releaseHours: 6,
};
export const releaseChecks = [
  { name: "no merges", merged: 0, last: morning, now: morning, expected: false },
  { name: "below both limits", merged: 2, last: morning, now: morning, expected: false },
  { name: "merge threshold met", merged: 3, last: morning, now: morning, expected: true },
  { name: "night holds a release", merged: 3, last: morning, now: night, expected: false },
  { name: "elapsed time alone is enough", merged: 1, last: morning, now: evening, expected: true },
];

export const reviewSettings = { autoMerge: true, maxFiles: 2, maxLines: 40 };
export const reviewRetryAt = morning + 10 * minute;
const waitingPr: Pick<AutonomyPr, "stage" | "why" | "ci" | "size" | "files" | "lines" | "reviewTries" | "nextReviewAt"> = {
  stage: "needs-roee", why: ["no review"], ci: "success", size: "S", files: 2, lines: 40,
  reviewTries: 1, nextReviewAt: reviewRetryAt,
};
export const reviewChecks = [
  { name: "still backing off", pr: waitingPr, now: reviewRetryAt - 1, expected: false },
  { name: "retry at the deadline", pr: waitingPr, now: reviewRetryAt, expected: true },
  { name: "attempts exhausted", pr: { ...waitingPr, reviewTries: 3 }, now: reviewRetryAt, expected: false },
  { name: "change exceeds file limit", pr: { ...waitingPr, files: 3 }, now: reviewRetryAt, expected: false },
];

export const feederSettings = {
  ...INBOX_DEFAULTS,
  codex: { ...CODEX_DEFAULTS, enabled: true, dailyCap: 1 },
};
const readyTask = (id: string) => `## Tasks\n### ${id}: List sample colors\nSize S · Who ANY · Paths apps/web/**\nShow sample colors in a list.\n`;
export const feederChecks = [
  { name: "empty board", now: morning, ready: "", used: 0, fail: false, added: 0, attempts: 0 },
  { name: "daytime work", now: morning, ready: readyTask("RT-1"), used: 0, fail: false, added: 1, attempts: 1 },
  { name: "daytime quota reached", now: morning, ready: readyTask("RT-2"), used: 1, fail: false, added: 0, attempts: 1 },
  { name: "add fails at night", now: night, ready: readyTask("RT-2"), used: 0, fail: true, added: 0, attempts: 2 },
  { name: "nighttime retry", now: night, ready: readyTask("RT-2"), used: 0, fail: false, added: 1, attempts: 3 },
];

export const selfWorkOutcomes = [
  { response: "ITEM DONE: sample item", expected: { kind: "item", text: "sample item" } },
  { response: "BLOCKED: no task left for self-work", expected: { kind: "all", text: "Nothing left for self-work on the board." } },
  { response: "BLOCKED: sample check failed", expected: { kind: "blocked", text: "sample check failed" } },
];
export const fallbackModels = [
  { tried: ["main/sample-first"], candidates: ["sample-first", "sample-second"], expected: "sample-second" },
  { tried: ["sample-first", "sample-second"], candidates: ["sample-first", "sample-second"], expected: undefined },
];

export const watchdogChecks = [
  { name: "no waiting work", elapsed: 0, queued: 0, fail: false, action: "none", restarts: 0 },
  { name: "first retry is too early", elapsed: 4, queued: 1, fail: false, action: "none", restarts: 0 },
  { name: "first restart fails", elapsed: 5, queued: 1, fail: true, action: "none", restarts: 1 },
  { name: "the failed restart counts toward backoff", elapsed: 19, queued: 1, fail: false, action: "none", restarts: 1 },
  { name: "second restart", elapsed: 20, queued: 1, fail: false, action: "restart", restarts: 2 },
  { name: "third restart", elapsed: 80, queued: 1, fail: false, action: "restart", restarts: 3 },
  { name: "retry limit reached", elapsed: 140, queued: 1, fail: false, action: "handoff", restarts: 3 },
];

export const nightLeadChecks = [
  { name: "daytime silence", now: morning, silentMinutes: 180, fail: false, expected: undefined },
  { name: "no previous run", now: night, silentMinutes: undefined, fail: false, expected: undefined },
  { name: "below silence threshold", now: night, silentMinutes: 89, fail: false, expected: undefined },
  { name: "wake fails at threshold", now: night, silentMinutes: 90, fail: true, expected: false },
  { name: "next wake succeeds", now: night + 120 * minute, silentMinutes: 210, fail: false, expected: true },
];

export const routineChecks = [
  { schedule: { kind: "download" }, after: morning, last: undefined, expected: Infinity },
  { schedule: { kind: "every", minutes: 1 }, after: morning, last: undefined, expected: morning + 5 * minute },
  { schedule: { kind: "every", minutes: 5 }, after: morning + 1, last: morning, expected: morning + 5 * minute },
] satisfies Array<{ schedule: Schedule; after: number; last: number | undefined; expected: number }>;
export const routineHours = [
  { now: morning, model: "local", expected: true },
  { now: night, model: "local", expected: false },
  { now: morning, model: "cloud", expected: false },
  { now: morning, model: "missing", expected: false },
];
export const autonomousHours = { enabled: true, from: "23:00", to: "08:00" };

export const nightBuildChecks = [
  { now: morning, expected: undefined },
  { now: night - 1, expected: undefined },
  { now: night, expected: "2025-01-15" },
  { now: midnight, expected: "2025-01-15" },
  { now: night + 301 * minute, expected: undefined },
];
const freeComputer: IdleState = { editorOpen: false, chats: 0, selfWork: false, downloads: 0, updating: false };
export const nightBuildHolds = [
  { state: freeComputer, expected: undefined },
  { state: { ...freeComputer, editorOpen: true }, expected: "editor" },
  { state: { ...freeComputer, guardHold: true }, expected: "busy" },
];

export const morningPass = {
  settings: { on: true, time: "10:00" },
  task: { id: "sample-task", title: "List sample colors", status: "waiting", runBy: "codex", addedAt: morning - 46 * 24 * 60 * minute },
  nextMorning: new Date(2025, 0, 16, 10).getTime(),
};

export const externalRun = { id: "sample-helper", title: "List sample colors", status: "running" } as const;
export const externalTimeout = 180 * minute;
