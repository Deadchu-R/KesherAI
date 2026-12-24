import { useCallback, useEffect, useState } from "react";
import type { DesignFolderRecord, DesignProposalState, DesignPublished } from "@kesher/shared";
import { api } from "../api";
import { startPolling } from "../poll";
import { mergeById } from "../stable-rows";

type State = DesignProposalState;
/** One design proposal (design-proposals.ts `DesignProposal`). */
export interface Proposal {
  id: string;
  group: string;
  title: string;
  screen: string;
  kind: "new" | "change";
  notes: string;
  variant?: string;
  receivedAt: string;
  state: State;
  note?: string;
  render: "waiting" | "done" | "failed" | "no-browser";
  renderError?: string;
  task?: string;
  /** The design task it answers (design-queue.ts): a task id or `rev-<proposal>`. */
  taskId?: string;
  /** When and where it went into the design doc (state "published"). */
  published?: DesignPublished;
  /** When and where it was written to the publish folder (state "folder"; DesignPublishFolder.tsx). */
  folder?: DesignFolderRecord;
  /** The approved proposal of the same screen and task this newer one would replace. */
  updateOf?: string;
  /** State "superseded": the newer proposal that took its place, and the state it had. */
  supersededBy?: string;
  was?: State;
  /** Kept with "keep both". */
  keep?: boolean;
}

/**
 * The design list as it came (`GET /api/design-proposals?fields=summary`), made safe once: a proposal sent by an older
 * PC, the relay or a model may miss its title, screen or notes, and a card must never throw on it (2026-12-07).
 *
 * @param raw - The answer's `items` (any JSON).
 * @returns The proposals with an id, their texts filled (empty when missing).
 */
export function safeProposals(raw: unknown): Proposal[] {
  if (!Array.isArray(raw)) return [];
  const s = (v: unknown, d = ""): string => (typeof v === "string" ? v : d);
  return raw.filter((p): p is Record<string, unknown> => typeof p === "object" && p !== null && typeof (p as { id?: unknown }).id === "string").map((p) => {
    const out: Record<string, unknown> = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== null));
    for (const k of ["group", "title", "screen", "notes", "receivedAt"]) out[k] = s(p[k]);
    out.state = s(p.state, "waiting");
    out.render = s(p.render, "waiting");
    out.kind = p.kind === "change" ? "change" : "new";
    return out as unknown as Proposal;
  });
}

/** The proposals, refreshed every 20 s; shared by the tab and its count chip (null until the first answer). */
export function useDesignProposals(): { items: Proposal[] | null; reload: () => void } {
  const [items, setItems] = useState<Proposal[] | null>(null);
  // Stable, and unchanged proposals keep their object (stable-rows.ts), so the memo rows skip a poll that changed nothing.
  const reload = useCallback(() => void api<{ items: Proposal[] }>("/api/design-proposals?fields=summary").then((r) => setItems((cur) => mergeById(cur ?? undefined, safeProposals(r?.items)) as Proposal[]), () => setItems((cur) => cur ?? [])), []);
  useEffect(() => {
    reload();
    const t = startPolling(reload, 20_000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, []);
  return { items, reload };
}
