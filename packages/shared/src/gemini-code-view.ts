/**
 * The "Gemini code" view of the task inbox (Tasks › Gemini code; the chat's `gemini_code_status` tool): the small code
 * tasks a Gemini chat agent takes with `kesher_next_code` and answers with `kesher_submit_code` (code-agents.ts), where
 * each one stands, and the standing agent chats E to H (when each last asked for a task). The PC builds it from the task
 * inbox (packages/core/src/chat-code-view.ts) and the page, the phone in remote and the chat card all read the same answer
 * from `GET /api/task-inbox/chat-code`, so there is no second source of truth.
 *
 * Pure and runtime-neutral: the PC builds the view, the web app and the chat tool read it.
 */
import { capText } from "./daily-limit.js";
import { manualCodePrompt, scheduleCodePrompt } from "./code-agents.js";

/** Where one code task stands (the order here is the order the page lists them in). */
export type ChatCodeRowState =
  /** The diff's checks are running. */
  | "checks"
  /** KesherAI received a diff and is applying it. */
  | "diff"
  /** Held for one agent letter until a time: the agent is writing the diff. */
  | "reserved"
  /** The diff was refused; the task is offered once more with the exact reason. */
  | "refused"
  /** Eligible, waiting for a Gemini chat to take it. */
  | "waiting"
  /** The branch `gem/<id>-<slug>` is pushed for review. */
  | "pushed"
  /** Ended without a branch (refused twice, checks failed, could not apply). */
  | "failed";

/** The states in display order. */
export const CHAT_CODE_STATES: readonly ChatCodeRowState[] = ["checks", "diff", "reserved", "refused", "waiting", "pushed", "failed"];

/** One code task as the page lists it. */
export interface ChatCodeRow {
  id: string;
  title: string;
  state: ChatCodeRowState;
  /** The agent letter holding it (state `reserved`, or the last one that worked on it). */
  agent?: string;
  /** When the reservation ends (ms), when known. */
  until?: number;
  /** The branch the work goes to (`gem/<id>-<slug>`). */
  branch?: string;
  /** The exact reason KesherAI refused the last diff (shown to the agent too). */
  reason?: string;
  /** Diffs refused so far (0, 1 or 2). */
  tries: number;
  /** Checks that passed and how many ran, once they ran. */
  checks?: { ok: number; total: number };
  /** The task's own note, cut (why it failed, what happened last). */
  note?: string;
  /** When it last changed (ms), for the order inside a state. */
  at?: number;
}

/** One standing agent chat (a letter) as the PC knows it. */
export interface ChatCodeAgent {
  letter: string;
  /** `never`: no `kesher_next_code` call seen from it yet (not set up, or not run yet). */
  state: "never" | "idle" | "holding";
  /** The last `kesher_next_code` call, a lease change or a diff from it (ms). */
  lastSeenAt?: number;
  /** The task it holds, with the reservation's end. */
  taskId?: string;
  until?: number;
}

/** The whole view. */
export interface ChatCodeView {
  /** Gemini chat code tasks are on (Settings › Task inbox › Gemini chat). */
  on: boolean;
  /** Why no task is offered now (the switch is off or today's cap is reached). */
  blocked?: string;
  /** Diffs taken in today and today's cap. */
  used: number;
  dailyCap: number;
  agents: ChatCodeAgent[];
  tasks: ChatCodeRow[];
  /** Eligible waiting tasks not listed (the list is cut). */
  more: number;
  /** When the PC built it (ms). */
  at: number;
}

/** The last thing the PC saw of one code agent (from the hub's lease events). */
export interface ChatCodeSeen {
  at: number;
  event: "leased" | "expired" | "done" | "idle";
  id?: string;
  until?: number;
}

/** The task fields {@link chatCodeRowState} reads. */
export interface ChatCodeTaskLike {
  status: string;
  runBy: string;
  pushed?: boolean;
  checks?: ReadonlyArray<{ ok: boolean }>;
  chat?: { agent?: string; tries: number; reason?: string };
}

/**
 * Where one task of the Gemini chat lane stands. A task that no chat agent has touched is `waiting`.
 *
 * @param t - The task.
 * @returns The state.
 */
export function chatCodeRowState(t: ChatCodeTaskLike): ChatCodeRowState {
  if (t.status === "running") return (t.checks?.length ?? 0) > 0 ? "checks" : "diff";
  if (t.status === "done" || t.status === "partial") return t.pushed ? "pushed" : "failed";
  if (t.status === "failed" || t.status === "declined" || t.status === "skipped") return "failed";
  if (t.chat?.reason) return "refused";
  if (t.runBy === "gemini-chat" && t.chat?.agent) return "reserved";
  return "waiting";
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v ? v.slice(0, max) : undefined);

/**
 * Checks the view before anything shows it (the page, the card and the saved chat card all read JSON).
 *
 * @param raw - The API's answer, the tool's `surface.data` or a card's saved JSON.
 * @returns The view, or undefined when it is not one. Unknown fields are dropped and every text is cut.
 */
export function parseChatCodeView(raw: unknown): ChatCodeView | undefined {
  if (!isObj(raw) || typeof raw.on !== "boolean" || !Array.isArray(raw.agents) || !Array.isArray(raw.tasks)) return undefined;
  const agents: ChatCodeAgent[] = raw.agents
    .filter((a): a is Record<string, unknown> => isObj(a) && typeof a.letter === "string" && /^[A-H]$/.test(a.letter) && (a.state === "never" || a.state === "idle" || a.state === "holding"))
    .slice(0, 8)
    .map((a) => ({ letter: a.letter as string, state: a.state as ChatCodeAgent["state"], ...(num(a.lastSeenAt) !== undefined ? { lastSeenAt: num(a.lastSeenAt)! } : {}), ...(str(a.taskId, 64) ? { taskId: str(a.taskId, 64)! } : {}), ...(num(a.until) !== undefined ? { until: num(a.until)! } : {}) }));
  const tasks: ChatCodeRow[] = raw.tasks
    .filter((t): t is Record<string, unknown> => isObj(t) && typeof t.id === "string" && typeof t.title === "string" && CHAT_CODE_STATES.includes(t.state as ChatCodeRowState))
    .slice(0, 60)
    .map((t) => {
      const c = isObj(t.checks) && num(t.checks.ok) !== undefined && num(t.checks.total) !== undefined ? { ok: num(t.checks.ok)!, total: num(t.checks.total)! } : undefined;
      return {
        id: (t.id as string).slice(0, 64),
        title: (t.title as string).slice(0, 200),
        state: t.state as ChatCodeRowState,
        tries: Math.max(0, Math.min(2, Math.round(num(t.tries) ?? 0))),
        ...(str(t.agent, 1) ? { agent: str(t.agent, 1)! } : {}),
        ...(num(t.until) !== undefined ? { until: num(t.until)! } : {}),
        ...(str(t.branch, 200) ? { branch: str(t.branch, 200)! } : {}),
        ...(str(t.reason, 600) ? { reason: str(t.reason, 600)! } : {}),
        ...(c ? { checks: c } : {}),
        ...(str(t.note, 300) ? { note: str(t.note, 300)! } : {}),
        ...(num(t.at) !== undefined ? { at: num(t.at)! } : {}),
      };
    });
  return {
    on: raw.on,
    ...(str(raw.blocked, 300) ? { blocked: str(raw.blocked, 300)! } : {}),
    used: Math.max(0, Math.round(num(raw.used) ?? 0)),
    dailyCap: Math.max(0, Math.round(num(raw.dailyCap) ?? 0)),
    agents,
    tasks,
    more: Math.max(0, Math.round(num(raw.more) ?? 0)),
    at: num(raw.at) ?? 0,
  };
}

/** What `kesher_next_code` is told to each standing chat: the prompt to paste and the scheduled one. */
export function chatCodePrompts(letter: string): { manual: string; schedule: string } {
  return { manual: manualCodePrompt(letter), schedule: scheduleCodePrompt(letter) };
}

/**
 * The view in a few lines for the model (English; the card shows the owner's language). Counts and short titles only.
 *
 * @param v - The view.
 * @returns The text.
 */
export function chatCodeText(v: ChatCodeView): string {
  const by = (s: ChatCodeRowState) => v.tasks.filter((t) => t.state === s);
  const list = (s: ChatCodeRowState) => by(s).slice(0, 5).map((t) => `${t.id} ${t.title.slice(0, 60)}`).join("; ");
  const lines = [
    v.on ? `Gemini chat code: on, ${v.used} of ${capText(v.dailyCap)} diffs taken in today.${v.blocked ? ` Nothing is offered now: ${v.blocked}` : ""}` : "Gemini chat code: off (Settings > Task inbox > Gemini chat).",
    `Agents: ${v.agents.map((a) => `${a.letter} ${a.state === "never" ? "not seen yet" : a.state}`).join(", ") || "none"}.`,
  ];
  for (const s of CHAT_CODE_STATES) {
    const n = by(s).length;
    if (n) lines.push(`${s}: ${n} (${list(s)})`);
  }
  if (v.more) lines.push(`${v.more} more eligible tasks wait.`);
  if (v.tasks.length === 0) lines.push("No code task is in the Gemini chat lane.");
  return lines.join("\n");
}
