import { useEffect, useState } from "react";
import { buildPanel, type InboxState, type LeadApproval, type LeadCard, type LeadPanel, type LeadTask } from "@kesher/shared";
import { api, withToken } from "./api";

/** What the lead chat shows live: the status cards, the panel, the approvals and the board's tasks. */
/** One item of the channel to Claude (core lead-inbox.ts). */
export interface ChannelItem { id: string; at: number; from: "lead" | "claude"; kind?: string; text: string; read?: boolean }
export interface LeadLive { cards: LeadCard[]; panel: LeadPanel; approvals: LeadApproval[]; tasks: LeadTask[]; channel: ChannelItem[] }

const EMPTY: LeadLive = { cards: [], panel: buildPanel([], 0), approvals: [], tasks: [], channel: [] };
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
  const [inbox, approvals] = await Promise.all([api<InboxState>("/api/task-inbox").catch(() => undefined), api<LeadApproval[]>("/api/approvals").catch(() => undefined)]);
  const channel = await api<ChannelItem[]>("/api/lead-chat/channel").catch(() => state.channel);
  const tasks = (inbox?.tasks ?? state.tasks) as LeadTask[];
  const list = approvals ?? state.approvals;
  set({ ...state, channel, tasks, approvals: list, panel: buildPanel(tasks, list) });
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
      const m = JSON.parse(e.data as string) as { card?: LeadCard; tick?: number; channel?: number };
      if (m.card) set({ ...state, cards: [...state.cards.filter((c) => c.id !== m.card!.id), m.card].slice(-40) });
      if (m.tick || m.channel) later();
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
