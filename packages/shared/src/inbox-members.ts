/**
 * The task inbox's executors as "members" (WORK_LIST 15 W2): one list with each agent's names, colour and state,
 * for the who-waits view and the `@` suggestions. Nothing is stored: the state is worked out from the tasks.
 */
import { agentAttentionOf, type AgentTaskLike } from "./agent-board.js";
import { partialReviewer } from "./inbox-waits.js";
import type { MentionMember } from "./agent-mention.js";
import { EXECUTOR_NAMES } from "./quota-failover.js";
import type { InboxExecutor } from "./task-inbox.js";

/** An executor that can be a member (`auto` is a choice, not an agent). */
export type MemberId = Exclude<InboxExecutor, "auto">;

/** What a member is doing; the first that fits, in this order. */
export type MemberState = "waits-on-you" | "busy" | "out-of-quota" | "free";

/** One agent in the list. */
export interface InboxMember extends MentionMember {
  id: MemberId;
  name: { he: string; en: string };
  /** Degrees on the colour wheel, the same wherever the agent is drawn. */
  hue: number;
  state: MemberState;
  /** The title of what it runs now. */
  running?: string;
  /** How many of its tasks wait in line. */
  queued: number;
  /** When its usage limit ends (ms), while it is inside one. */
  until?: number;
}

/** The task fields the state reads. */
export type MemberTaskLike = AgentTaskLike & { runBy?: string; merged?: string };

/** Who the members are: the names after `@` (the first is the suggested one), the Hebrew name and the colour. */
const MEMBERS: Readonly<Record<MemberId, { aliases: readonly string[]; he: string; hue: number }>> = {
  claude: { aliases: ["claude-code", "claude", "קלוד-קוד", "קלוד"], he: "Claude Code", hue: 20 },
  opus: { aliases: ["opus", "claude-opus", "אופוס"], he: "Claude Opus", hue: 40 },
  codex: { aliases: ["codex", "קודקס"], he: "Codex", hue: 170 },
  ghostcli: { aliases: ["ghostcli", "ghost-cli"], he: "GhostCLI", hue: 265 },
  opencode: { aliases: ["opencode", "open-code"], he: "OpenCode Go", hue: 190 },
  antigravity: { aliases: ["antigravity", "agy"], he: "Antigravity", hue: 300 },
  gemini: { aliases: ["gemini", "ג'מיני", "ג׳מיני"], he: "Gemini", hue: 220 },
  "gemini-code": { aliases: ["gemini-code"], he: "Gemini לקוד", hue: 235 },
  "gemini-chat": { aliases: ["gemini-chat"], he: "Gemini בצ׳אט", hue: 250 },
  local: { aliases: ["local", "מקומי", "המקומי"], he: "המודל המקומי", hue: 140 },
};

/**
 * The members and their state.
 *
 * @param tasks - The inbox's tasks.
 * @param limits - Executors inside a usage limit (`provider` is the executor's id).
 * @param now - The time (ms).
 */
export function inboxMembers(tasks: readonly MemberTaskLike[], limits: readonly { provider: string; until: number }[] = [], now = Date.now()): InboxMember[] {
  return (Object.keys(MEMBERS) as MemberId[]).map((id) => {
    const own = tasks.filter((t) => t.runBy === id);
    const waits = own.some((t) => (t.status === "partial" ? partialReviewer(t) === "roee" : agentAttentionOf(t, now).state === "needs-you"));
    const running = own.find((t) => t.status === "running");
    const limit = limits.find((l) => l.provider === id && l.until > now);
    const queued = own.filter((t) => t.status === "waiting" || t.status === "queued").length;
    const state: MemberState = waits ? "waits-on-you"
      : running ? "busy"
      : limit ? "out-of-quota"
      : "free";
    const m = MEMBERS[id];
    return { id, aliases: m.aliases, name: { he: m.he, en: EXECUTOR_NAMES[id] }, hue: m.hue, state, queued, ...(running ? { running: running.title } : {}), ...(limit ? { until: limit.until } : {}) };
  });
}
