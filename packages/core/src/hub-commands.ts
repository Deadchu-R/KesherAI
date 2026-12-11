/**
 * Run and Cancel for the task inbox, pressed on the owner's paired phone or the Kesher Cloud hub page (a sealed
 * `command`; hub-client.ts checks that it came from a paired phone). Run is the user's own press, as the PC's Run
 * button: one press is one run, with every check of `TaskInbox.run` (Antigravity only, one at a time, the daily limit,
 * the quota, the PC not busy). Cancel skips a waiting task, or stops a running one (its work so far is kept).
 */
import type { AgentLabel, HubCommandAction } from "@kesher/shared";

/** What a command needs from the app. */
export interface InboxCommandDeps {
  /** The inbox's task ids now. */
  ids: () => Promise<string[]>;
  /** The inbox id of a task another device wrote to Google Drive (tasks-sync.ts), by its Drive record id. */
  fromDrive?: (recordId: string) => Promise<string | undefined>;
  run: (id: string, approvedBy: string) => Promise<unknown>;
  /** Whether the task is running now (Cancel stops it then). */
  running: (id: string) => Promise<boolean>;
  stop: (id: string) => Promise<boolean>;
  skip: (id: string) => Promise<unknown>;
  /** Asks "Run this task in Antigravity?" again (inbox-runner.ts askRun); the earlier ask expired. */
  ask?: (id: string) => Promise<unknown>;
  /** "Add to queue" / "Take out of the queue" (inbox-runner.ts queueAdd / queueRemove). */
  queue?: (id: string, approvedBy: string) => Promise<unknown>;
  unqueue?: (id: string) => Promise<unknown>;
  /** Sets "ask before the next task" of an executor (saved in the settings). */
  askNext?: (executor: "antigravity" | "local", on: boolean) => Promise<unknown>;
  /** "Already built" (inbox-runner.ts markBuilt): ends the task as done without a run, with an optional note. */
  built?: (id: string, note?: string) => Promise<unknown>;
}

/**
 * Carries out Run or Cancel for one inbox task.
 *
 * @param d - The inbox.
 * @param action - Run or Cancel.
 * @param taskId - The inbox id, or the Drive record id of a task another device wrote.
 * @param from - The verified device that pressed it.
 * @param on - `inbox-asknext` only: the setting's new value.
 * @param note - `inbox-built` only: the optional commit or file that shows it is built.
 * @returns Done, or why not (the inbox's own words).
 */
export async function inboxCommand(d: InboxCommandDeps, action: HubCommandAction, taskId: string, from: { id: string }, on = false, note?: string): Promise<{ ok: boolean; text: string }> {
  if (action === "agent-label" || action === "assign" || action === "board") return { ok: false, text: "Not a task command." };
  if (action === "inbox-asknext") {
    if (!d.askNext || (taskId !== "antigravity" && taskId !== "local")) return { ok: false, text: "This PC cannot change that yet." };
    await d.askNext(taskId, on);
    return { ok: true, text: on ? "The PC will ask before the next task." : "The next task will start by itself." };
  }
  const ids = await d.ids();
  const id = ids.includes(taskId) ? taskId : await d.fromDrive?.(taskId);
  if (!id || !ids.includes(id)) return { ok: false, text: "This PC does not have that task." };
  try {
    if (action === "inbox-ask") {
      if (!d.ask) return { ok: false, text: "This PC cannot ask again yet." };
      await d.ask(id);
      return { ok: true, text: "Asked again on the PC." };
    }
    if (action === "inbox-queue") {
      if (!d.queue) return { ok: false, text: "This PC cannot queue yet." };
      await d.queue(id, `hub:${from.id}`);
      return { ok: true, text: "Added to the queue." };
    }
    if (action === "inbox-built") {
      if (!d.built) return { ok: false, text: "This PC cannot mark a task as built yet." };
      await d.built(id, note);
      return { ok: true, text: "Marked as already built." };
    }
    if (action === "inbox-unqueue") {
      await d.unqueue?.(id);
      return { ok: true, text: "Taken out of the queue." };
    }
    if (action === "inbox-run") {
      const started = (await d.run(id, `hub:${from.id}`)) as { note?: string } | undefined;
      // A press that waits behind another run says so; either way the page treats the task as no longer waiting for Run.
      return { ok: true, text: started?.note?.startsWith("Queued") ? "Queued: it starts after the task now running." : "Started on the PC." };
    }
    if (await d.running(id)) return (await d.stop(id)) ? { ok: true, text: "Stopped; the work so far is kept." } : { ok: false, text: "It could not be stopped." };
    await d.skip(id);
    return { ok: true, text: "Cancelled." };
  } catch (e) {
    return { ok: false, text: ((e as Error).message || "It did not work.").slice(0, 300) };
  }
}

/** What renaming an agent from the hub needs from the app. */
export interface AgentLabelDeps {
  /** Whether this PC has the run (a chat helper's or an inbox run's id). */
  known: (runId: string) => Promise<boolean>;
  /** Keeps the label (agent-labels.ts); the app then sends the run's state again. */
  set: (runId: string, label: AgentLabel) => AgentLabel | undefined;
}

/**
 * Renames an agent run and sets its note, pressed on the owner's paired phone or hub page (hub-client.ts checks the
 * sender). Only a run this PC has is labelled, so a stray id never grows the list.
 *
 * @param d - The runs and the labels.
 * @param runId - The run.
 * @param label - Its new name and note (cleaned by the protocol and again by the store; empty clears).
 * @returns Done, or why not.
 */
export async function agentLabelCommand(d: AgentLabelDeps, runId: string, label: AgentLabel): Promise<{ ok: boolean; text: string }> {
  if (!(await d.known(runId).catch(() => false))) return { ok: false, text: "This PC does not have that agent." };
  const l = d.set(runId, { ...(label.name ? { name: label.name } : {}), ...(label.note ? { note: label.note } : {}) });
  if (!l) return { ok: false, text: "This PC does not have that agent." };
  return { ok: true, text: l.name || l.note ? "Saved on the PC." : "Cleared on the PC." };
}
