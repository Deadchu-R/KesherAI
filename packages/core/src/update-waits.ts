/**
 * Reads what runs now, once, for everything that holds an update back: the "install when free" waiter
 * (install-when-free.ts), "Update now" and "Update in parts" (their 409 answers), `GET /api/updates/waiting` (the
 * Updates page, the chat's Updates surface, the phone and the desktop tray) and the long-wait phone notification.
 * The list itself and its words are in @kesher/shared (update-waits.ts), so every screen says the same thing.
 */

import { updateWaitsOf, type UpdateWaitFacts, type UpdateWaits } from "@kesher/shared";
import type { FreeState } from "./install-when-free.js";
import { localCall } from "./local-call.js";
import { localRuns } from "./local-runs.js";
import type { KesherServices } from "./services.js";
import { unityCompilingCount } from "./unity-fast.js";

/**
 * The facts: open chats that work or wait (with their titles and ids), self-work, downloads, the install, study calls,
 * the agent task, compiling editors, background builds, local runs (picture, video, music, 3D; local-runs.ts) and the lead
 * session (lead-session.ts). A part that cannot be read counts as not running. A running game is not a fact here: it
 * never holds an update.
 *
 * @param s - The services.
 * @param waitingSince - When the update started waiting for a free moment (ms), if it waits: the lead holds at most
 *   two hours from then (shared `leadHoldOf`).
 * @returns The facts for {@link updateWaitsOf} and {@link freeStateOf}.
 */
export async function readUpdateFacts(s: KesherServices, waitingSince?: number): Promise<UpdateWaitFacts> {
  const activity = s.conversations.activitySince();
  // Every open chat that works or waits, by name; only the working ones hold (update-waits.ts in @kesher/shared).
  const chats = Object.entries(activity).map(([id, a]) => ({ id, name: s.library.summary(id)?.title ?? id, status: a.status, since: a.since, ...(a.model ? { model: a.model } : {}) }));
  const run = (await localCall<{ run?: { status?: string; goal?: string } | null }>(s.config.port, "GET", "/api/self-work").catch(() => ({ json: { run: null } }))).json.run;
  const jobs = await s.conversations.jobs().running().catch(() => []);
  const agent = s.taskInbox?.runningTask();
  const leadHold = s.leadSession?.hold(waitingSince) ?? "none";
  const leadSeen = s.leadSession?.last();
  return {
    chats,
    // In the desktop app self-work runs in its own window-less process (routes/self-work.ts): it keeps running through
    // the update and moves to the new version after its current item, so it does not hold the update.
    selfWork: run?.status === "running" ? { ...(run.goal ? { goal: run.goal } : {}), ...(s.workerHost ? { ownProcess: true } : {}) } : undefined,
    downloads: s.downloads.list().filter((j) => j.status === "downloading" || j.status === "queued").map((j) => ({ id: j.id, label: j.label })),
    updating: s.updater.status().running,
    study: s.studyBusy?.() ?? 0,
    agentTask: agent ? { id: agent.id, title: agent.title } : undefined,
    engineBusy: unityCompilingCount() + jobs.filter((j) => /^unreal-compile:/.test(j.key)).length,
    // Compile jobs are counted above; the other jobs (packaging, release and night builds) keep running through it.
    builds: jobs.filter((j) => !/^unreal-compile:/.test(j.key)).map((j) => ({ key: j.key, ...(Date.parse(j.startedAt) ? { since: Date.parse(j.startedAt) } : {}) })),
    localRuns: localRuns.active().map((r) => ({ kind: r.kind, since: r.since })),
    lead: leadHold !== "none" && leadSeen !== undefined ? { lastSeen: leadSeen, ...(leadHold === "capped" ? { capped: true } : {}) } : undefined,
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
    chats: f.chats.filter((c) => c.status === "running").length,
    selfWork: !!f.selfWork && !f.selfWork.ownProcess,
    downloads: f.downloads.length,
    updating: f.updating,
    study: f.study,
    ...(f.agentTask ? { agentTask: f.agentTask.title } : {}),
    engineBusy: f.engineBusy,
    localRuns: f.localRuns?.length ?? 0,
    ...(f.lead && !f.lead.capped ? { lead: true } : {}),
  };
}

/**
 * What the update waits for now, by name (the answer of `GET /api/updates/waiting`).
 *
 * @param s - The services.
 * @param waitingSince - When the update started waiting for a free moment (ms), if it waits.
 * @returns The list, how many items hold, and whether "Update now anyway" is safe.
 */
export async function readUpdateWaits(s: KesherServices, waitingSince?: number): Promise<UpdateWaits> {
  const now = Date.now();
  return updateWaitsOf(await readUpdateFacts(s, waitingSince), now);
}
