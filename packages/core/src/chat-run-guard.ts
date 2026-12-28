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
 *
 * "Stop what is stuck" (stuck-stop.ts, Roee 9.12): while `autoStop` gives a number of minutes (autonomous mode, inside the
 * autonomous hours or on for the day) a turn with no progress for that long is stopped by itself with a grey note, in
 * any chat that is not an unattended run. Only no progress stops it: the other limits are still advised (in the chats
 * that `on` watches), and the clock keeps running after them. `hold` (a model load, an engine job, a running game) pauses the clock like
 * an approval. The person using the chat (a message, an approval answer: `touched`) counts as progress, so a chat
 * someone is working in is never "stuck". `onStuck` hears each automatic stop once (recorded, told, put on the
 * "Continue what was running" card).
 */
import type { AgentEvent, RunGuardReason } from "@kesher/shared";
import { limitsFor, RunGuard, RunWatch } from "./agent-watch.js";
import { stuckChatNote } from "@kesher/shared";

/** What the chat guard needs from a chat's session (an AgentSession fits). */
export interface GuardedChat {
  on(event: "event", f: (e: AgentEvent) => void): unknown;
  off(event: "event", f: (e: AgentEvent) => void): unknown;
  /** Shows the "may be stuck" line to the user (not to the model). */
  runGuardAdvice(reason: RunGuardReason): void;
  /** Adds a grey note to the chat (the reason of an automatic stop). */
  note?(text: string): void;
  /** The chat's own Stop (aborts the model and the running tool). */
  stop?(): void;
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

/** The chat events that count as progress by themselves (a tool call counts when it is not a repeat). */
export const PROGRESS_EVENTS: ReadonlySet<AgentEvent["type"]> = new Set<AgentEvent["type"]>(["user", "assistant", "receipt", "approval_request", "approval_result", "question", "answer", "tool_progress", "undo", "plan", "todo"]);

/**
 * Watches every turn of one chat and advises once per turn when it looks stuck.
 *
 * @param chat - The chat's session.
 * @param o.on - Whether to watch the turn that starts now (the setting, and not a persona, group or unattended chat).
 * @param o.limits - The numbers (the task inbox's settings: `stallMinutes`, `maxRequests`, `maxMinutes`).
 * @param o.now - The clock (tests replace it).
 * @param o.everyMs - How often the guard looks (tests make it short).
 * @param o.autoStop - Minutes without progress after which a turn is stopped by itself; undefined while it does not apply.
 * @param o.hold - True while the turn legitimately waits for a model load, an engine job or a running game.
 * @param o.touched - When the person last used this chat (ms; a message, an approval answer): it counts as progress.
 * @param o.onStuck - Hears an automatic stop (the minutes that ran out), once per turn.
 * @returns A function that stops watching.
 */
export function watchChatTurns(chat: GuardedChat, o: { on: () => boolean; limits: () => { maxMinutes?: number; stallMinutes?: number; maxRequests?: number }; now?: () => number; everyMs?: number; autoStop?: () => number | undefined; hold?: () => boolean; touched?: () => number; onStuck?: (minutes: number) => void }): () => void {
  const now = o.now ?? Date.now;
  let turn: { guard: RunGuard; timer: ReturnType<typeof setInterval> } | undefined;
  // Progress is what moves the work: a message, a file change, an approval or question, a long tool saying it is busy,
  // or a step that is not a repeat (RunWatch.step). Tool results, compactions and token counts alone are not: an agent
  // that searches the same things over and over makes many of those (found 13.12). While it waits for the user, the
  // clock does not count.
  let seen = 0;
  let waiting = false;
  const end = () => {
    if (turn) clearInterval(turn.timer);
    turn = undefined;
  };
  const start = () => {
    seen = 0;
    waiting = false;
    const probe = async () => ({ fp: waiting ? `w${now()}` : `${seen}:${o.touched?.() ?? 0}`, files: [] });
    const auto = o.autoStop?.();
    const lim = limitsFor(0, auto ? { ...o.limits(), stallMinutes: auto } : o.limits());
    const watch = new RunWatch(lim, now, probe, o.hold);
    const stop = auto && chat.stop
      ? () => {
          chat.note?.(stuckChatNote(auto));
          chat.stop?.();
          o.onStuck?.(auto);
        }
      : undefined;
    const advise = o.on() ? ({ reason }: { reason: string }) => chat.runGuardAdvice(reason === "danger" ? "stuck" : (reason as RunGuardReason)) : undefined;
    const guard = new RunGuard(watch, { log: () => undefined, ...(stop ? { stop, stops: (r) => r === "stall" } : {}), ...(advise ? { advise } : {}) }, now);
    const timer = setInterval(() => void guard.tick().catch(() => undefined), o.everyMs ?? CHAT_GUARD_EVERY_MS);
    timer.unref?.();
    turn = { guard, timer };
  };
  const onEvent = (e: AgentEvent) => {
    if (e.type === "run_guard") return;
    if (e.type === "status") {
      if (e.status === "running" || e.status === "waiting") {
        if (!turn && e.status === "running" && (o.on() || o.autoStop?.() !== undefined)) start();
        waiting = e.status === "waiting";
      } else end();
    }
    if (!turn) return;
    if (PROGRESS_EVENTS.has(e.type)) seen++;
    if (e.type === "tool_call") turn.guard.step({ tool: e.name, args: e.input });
  };
  chat.on("event", onEvent);
  return () => {
    end();
    chat.off("event", onEvent);
  };
}
