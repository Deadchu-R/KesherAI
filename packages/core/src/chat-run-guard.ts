/**
 * The run guard in a user's own chats (agent-watch.ts; WORK_LIST "Run guard in user chats"). Each turn of a chat gets a
 * {@link RunGuard} with `advise` only: it never stops the turn and never adds anything to what the model sees. When a
 * turn looks stuck (no progress, the same step again and again, the step budget, the safety ceiling) the chat gets one
 * `run_guard` event, which the web app shows under the live turn with "Hint" (a suggested message put into the
 * composer, never sent by itself) and "Stop" (the chat's own stop). At most once per turn.
 *
 * Progress is any event from the chat (a step, its output, words of the answer); a turn waiting for the user's
 * approval or answer is never "stuck". The caller decides which chats it watches (`on`): not persona or group chats,
 * not unattended runs (self-work and the task inbox have their own guard), and only while the setting is on.
 */
import type { AgentEvent, RunGuardReason } from "@kesher/shared";
import { limitsFor, RunGuard, RunWatch } from "./agent-watch.js";

/** What the chat guard needs from a chat's session (an AgentSession fits). */
export interface GuardedChat {
  on(event: "event", f: (e: AgentEvent) => void): unknown;
  off(event: "event", f: (e: AgentEvent) => void): unknown;
  /** Shows the "may be stuck" line to the user (not to the model). */
  runGuardAdvice(reason: RunGuardReason): void;
}

/**
 * Whether a chat's turn is watched: the setting (Settings › Chats, `chat.runGuardAdvise`, on unless false), and not a
 * persona or group chat (their instructions are who the model is) or an unattended run (self-work, the task inbox).
 *
 * @param c - The setting, whether no one watches the chat, its persona and its group members.
 */
export function chatGuardOn(c: { setting?: boolean; unattended?: boolean; personaId?: string; group?: readonly string[] }): boolean {
  return c.setting !== false && !c.unattended && !c.personaId && !c.group?.length;
}

/** How often the chat guard looks at the clock during a turn (ms). */
export const CHAT_GUARD_EVERY_MS = 30_000;

/**
 * Watches every turn of one chat and advises once per turn when it looks stuck.
 *
 * @param chat - The chat's session.
 * @param o.on - Whether to watch the turn that starts now (the setting, and not a persona, group or unattended chat).
 * @param o.limits - The numbers (the task inbox's settings: `stallMinutes`, `maxRequests`, `maxMinutes`).
 * @param o.now - The clock (tests replace it).
 * @param o.everyMs - How often the guard looks (tests make it short).
 * @returns A function that stops watching.
 */
export function watchChatTurns(chat: GuardedChat, o: { on: () => boolean; limits: () => { maxMinutes?: number; stallMinutes?: number; maxRequests?: number }; now?: () => number; everyMs?: number }): () => void {
  const now = o.now ?? Date.now;
  let turn: { guard: RunGuard; timer: ReturnType<typeof setInterval> } | undefined;
  // Every event of the turn is progress; while it waits for the user, the clock does not count.
  let seen = 0;
  let waiting = false;
  const end = () => {
    if (turn) clearInterval(turn.timer);
    turn = undefined;
  };
  const start = () => {
    seen = 0;
    waiting = false;
    const probe = async () => ({ fp: waiting ? `w${now()}` : String(seen), files: [] });
    const guard = new RunGuard(new RunWatch(limitsFor(0, o.limits()), now, probe), { log: () => undefined, advise: ({ reason }) => chat.runGuardAdvice(reason === "danger" ? "stuck" : reason) }, now);
    const timer = setInterval(() => void guard.tick().catch(() => undefined), o.everyMs ?? CHAT_GUARD_EVERY_MS);
    timer.unref?.();
    turn = { guard, timer };
  };
  const onEvent = (e: AgentEvent) => {
    if (e.type === "run_guard") return;
    if (e.type === "status") {
      if (e.status === "running" || e.status === "waiting") {
        if (!turn && e.status === "running" && o.on()) start();
        waiting = e.status === "waiting";
      } else end();
    }
    if (!turn) return;
    seen++;
    if (e.type === "tool_call") turn.guard.step({ tool: e.name, args: e.input });
  };
  chat.on("event", onEvent);
  return () => {
    end();
    chat.off("event", onEvent);
  };
}
