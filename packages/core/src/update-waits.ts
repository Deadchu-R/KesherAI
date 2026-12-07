/**
 * Reads what runs now, once, for everything that holds an update back: the "install when free" waiter
 * (install-when-free.ts), "Update now" and "Update in parts" (their 409 answers), `GET /api/updates/waiting` (the
 * Updates page, the chat's Updates surface, the phone and the desktop tray) and the long-wait phone notification.
 * The list itself and its words are in @kesher/shared (update-waits.ts), so every screen says the same thing.
 */

import { updateWaitsOf, type UpdateWaitFacts, type UpdateWaits } from "@kesher/shared";
import { blockingChats, type FreeState } from "./install-when-free.js";
import { localCall } from "./local-call.js";
import { localRuns } from "./local-runs.js";
import type { KesherServices } from "./services.js";
import { unityCompilingCount } from "./unity-fast.js";

/**
 * The facts: blocking chats with their titles, self-work, downloads, the install, study calls, the agent task, game
 * mode, compiling editors, background builds and local runs (picture, video, music, 3D; local-runs.ts). A part that cannot be read counts as not running.
 *
 * @param s - The services.
 * @param now - The time now (ms).
 * @returns The facts for {@link updateWaitsOf} and {@link freeStateOf}.
 */
export async function readUpdateFacts(s: KesherServices, now = Date.now()): Promise<UpdateWaitFacts> {
  const activity = s.conversations.activitySince();
  const chats = blockingChats(activity, now).map((id) => ({ name: s.library.summary(id)?.title ?? id, status: activity[id]!.status, since: activity[id]!.since }));
  const run = (await localCall<{ run?: { status?: string; goal?: string } | null }>(s.config.port, "GET", "/api/self-work").catch(() => ({ json: { run: null } }))).json.run;
  const jobs = await s.conversations.jobs().running().catch(() => []);
  const agent = s.taskInbox?.runningTask();
  return {
    chats,
    selfWork: run?.status === "running" ? { ...(run.goal ? { goal: run.goal } : {}) } : undefined,
    downloads: s.downloads.list().filter((j) => j.status === "downloading" || j.status === "queued").map((j) => ({ label: j.label })),
    updating: s.updater.status().running,
    study: s.studyBusy?.() ?? 0,
    agentTask: agent ? { title: agent.title } : undefined,
    gameMode: s.guard.gameMode,
    engineBusy: unityCompilingCount() + jobs.filter((j) => /^unreal-compile:/.test(j.key)).length,
    // Compile jobs are counted above; the other jobs (packaging, release and night builds) keep running through it.
    builds: jobs.filter((j) => !/^unreal-compile:/.test(j.key)).map((j) => ({ key: j.key, ...(Date.parse(j.startedAt) ? { since: Date.parse(j.startedAt) } : {}) })),
    localRuns: localRuns.active().map((r) => ({ kind: r.kind, since: r.since })),
  };
}

/**
 * The waiter's counts from the facts (the same reading, so the card's pills and the named list never disagree).
 *
 * @param f - The facts.
 * @returns What is busy, as install-when-free.ts reads it.
 */
export function freeStateOf(f: UpdateWaitFacts): FreeState {
  return {
    chats: f.chats.length,
    selfWork: !!f.selfWork,
    downloads: f.downloads.length,
    updating: f.updating,
    study: f.study,
    ...(f.agentTask ? { agentTask: f.agentTask.title } : {}),
    gameMode: f.gameMode,
    engineBusy: f.engineBusy,
    localRuns: f.localRuns?.length ?? 0,
  };
}

/**
 * What the update waits for now, by name (the answer of `GET /api/updates/waiting`).
 *
 * @param s - The services.
 * @returns The list, how many items hold, and whether "Update now anyway" is safe.
 */
export async function readUpdateWaits(s: KesherServices): Promise<UpdateWaits> {
  const now = Date.now();
  return updateWaitsOf(await readUpdateFacts(s, now), now);
}
