import { useEffect, useState } from "react";
import { buildPanel, safeInboxSummary, type MorningProposal, type LeadApproval, type LeadCard, type LeadPanel, type LeadProactiveInput, type LeadTask } from "@kesher/shared";
import { api, withToken } from "./api";
import { INBOX_SUMMARY_PATH } from "./inbox-delta";
import { farAway } from "./inbox-first";
import { readLeadBoard, withServerTotal, type LeadBoardRead } from "./lead-load";

/** What the lead chat shows live: the status cards, the panel, the approvals and the board's tasks. */
/** One item of the channel to Claude (core lead-inbox.ts). */
export interface ChannelItem { id: string; at: number; from: "lead" | "claude"; kind?: string; text: string; read?: boolean }
export interface LeadLive {
  cards: LeadCard[];
  panel: LeadPanel;
  approvals: LeadApproval[];
  tasks: LeadTask[];
  channel: ChannelItem[];
  /** The morning pass's proposals waiting for an answer (GET /api/lead-chat/morning). */
  morning: MorningProposal[];
  /** Claude Code's last quota reading and the weekly stop line, for the "expiring quota" card. */
  claude?: LeadProactiveInput["claude"];
  /** The update's wait (`GET /api/updates/ready` → `wait`), for the "release waiting" card. */
  update?: LeadProactiveInput["update"];
}

const EMPTY: LeadLive = { cards: [], panel: buildPanel([], 0), approvals: [], tasks: [], channel: [], morning: [] };
let state: LeadLive = EMPTY;
const listeners = new Set<(s: LeadLive) => void>();
let source: EventSource | undefined;
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

const set = (s: LeadLive) => {
  state = s;
  for (const l of listeners) l(s);
};

/** Reads the board (light list, ETag) and the approvals once; called after each event, never on a timer. */
export async function refreshLead(): Promise<void> {
  // A phone or a page from away asks by status only what the board and its panel show (lead-load.ts); the computer reads the whole list.
  const far = farAway();
  let read = undefined as LeadBoardRead<LeadTask> | undefined;
  const [inbox, approvals, ready] = await Promise.all([
    // Made safe once (shared inbox-summary.ts): an older PC or the relay may leave out or null any field.
    far
      ? readLeadBoard<LeadTask>((p) => api<unknown>(p)).then((r) => { read = r; return r ? safeInboxSummary({ ...(r.head as object), tasks: r.tasks }) : undefined; }, () => undefined)
      : api<unknown>(INBOX_SUMMARY_PATH).then(safeInboxSummary, () => undefined),
    api<LeadApproval[]>("/api/approvals").catch(() => undefined),
    api<{ wait?: LeadProactiveInput["update"] }>("/api/updates/ready").catch(() => undefined),
  ]);
  const channel = await api<ChannelItem[]>("/api/lead-chat/channel").catch(() => state.channel);
  const morning = await api<{ proposals: MorningProposal[] }>("/api/lead-chat/morning").then((m) => m.proposals, () => state.morning);
  const tasks = (inbox?.tasks ?? state.tasks) as LeadTask[];
  const list = approvals ?? state.approvals;
  const claude = inbox ? { ...(inbox.claude?.quota ? { quota: inbox.claude.quota } : {}), ...(inbox.settings?.claude?.weekMax !== undefined ? { weekMax: inbox.settings.claude.weekMax } : {}) } : state.claude;
  const update = ready ? ready.wait : state.update;
  // A read that answered without a wait (or without a quota) clears the old one; a failed read keeps it.
  const { claude: _c, update: _u, ...rest } = state;
  set({ ...rest, channel, morning, tasks, approvals: list, panel: read && inbox ? withServerTotal(buildPanel(tasks, list), read) : buildPanel(tasks, list), ...(claude ? { claude } : {}), ...(update ? { update } : {}) });
}

/** One refresh a moment after the last event (a burst of notes makes one read). */
const later = () => {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void refreshLead(), 1200);
};

/** Opens the one shared live connection (EventSource, through the same token as remote) while a page uses it. */
function open(): void {
  if (source || typeof EventSource === "undefined") return;
  void refreshLead();
  source = new EventSource(withToken("/api/lead-chat/live"));
  source.onmessage = (e) => {
    try {
      const m = JSON.parse(e.data as string) as { card?: LeadCard; tick?: number; channel?: number; morning?: number };
      if (m.card) set({ ...state, cards: [...state.cards.filter((c) => c.id !== m.card!.id), m.card].slice(-40) });
      if (m.tick || m.channel || m.morning) later();
    } catch {
      /* a broken line is skipped */
    }
  };
}

/** The live lead-chat data; the connection closes when no page uses it. */
export function useLeadLive(): LeadLive {
  const [s, setS] = useState(state);
  useEffect(() => {
    listeners.add(setS);
    open();
    setS(state);
    return () => {
      listeners.delete(setS);
      if (!listeners.size) {
        source?.close();
        source = undefined;
      }
    };
  }, []);
  return s;
}
