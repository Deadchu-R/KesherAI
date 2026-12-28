/**
 * What runs now (the Home and the chat's "my screen"): one line with the first of them, opening to all, each with its
 * progress and a way to stop it. Nothing running draws nothing.
 */
import { useEffect, useState } from "react";
import type { InboxEta, InboxTaskView } from "@kesher/shared";
import { api } from "./api";
import { startPolling } from "./poll";
import { toast, useLibrary } from "./library";
import { ACTIVE, eta, useDownloads } from "./Downloads";
import { L } from "./pages/InboxBell";
import type { PcStatus } from "./ComputerHub";
import { Card } from "./ui/Look";
import { Button } from "./ui/Button";

export interface Live {
  pc?: PcStatus;
  name?: string;
  activity: Record<string, { status: string; since: number }>;
  selfWork?: { status?: string; startedAt?: number; until?: number; items?: unknown[] } | undefined;
  tasks: InboxTaskView[];
  eta?: InboxEta["tasks"] | undefined;
}

/** @returns The computer's state and what runs, kept fresh, and a reload for after an action. */
export function useHomeLive(): [Live, () => void] {
  const [live, setLive] = useState<Live>({ activity: {}, tasks: [] });
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    // Each answer is shown as it comes: a slow one does not hold the others back.
    const read = <T,>(path: string, put: (r: T | undefined) => Partial<Live>) =>
      api<T>(path).catch(() => undefined).then((r) => void (alive && setLive((v) => ({ ...v, ...put(r) }))));
    void read<{ name?: string }>("/api/remote/links", (r) => (r?.name ? { name: r.name } : {}));
    const stop = startPolling(() => Promise.all([
      read<PcStatus>("/api/pc-status", (pc) => ({ pc: pc?.cards ? pc : undefined })),
      read<Live["activity"]>("/api/conversations/activity?since=1", (activity) => ({ activity: activity ?? {} })),
      read<{ run?: Live["selfWork"] }>("/api/self-work", (r) => ({ selfWork: r?.run ?? undefined })),
      read<{ tasks?: InboxTaskView[]; eta?: InboxEta }>("/api/task-inbox?fields=summary&status=running", (r) => ({ tasks: r?.tasks?.filter((x) => x.status === "running") ?? [], eta: r?.eta?.tasks })),
    ]).then(() => undefined), 5000, { whenHidden: "pause" });
    return () => {
      alive = false;
      stop();
    };
  }, [n]);
  return [live, () => setN((x) => x + 1)];
}

const left = (ms: number) => L(`נשארו ${eta(ms / 1000)}`, `${eta(ms / 1000)} left`);

/** How much of the way from `start` to `end` has passed, 0 to 100. */
const passed = (start: number, end: number, now: number) => Math.round(Math.min(100, Math.max(0, ((now - start) / (end - start)) * 100)));

/** A running task's note and bar: from the queue's estimate; without one, only that it runs. */
export function taskProgress(startedAt: number | undefined, etaAt: number | undefined, now: number): { note: string; pct?: number } {
  if (!etaAt || etaAt <= now) return { note: L("משימה", "task") };
  return { note: left(etaAt - now), ...(startedAt && startedAt < etaAt ? { pct: passed(startedAt, etaAt, now) } : {}) };
}

/** Self-work's note and bar: the items done, and the time it was given (the bar is that time passing). */
export function selfWorkProgress(run: NonNullable<Live["selfWork"]>, now: number): { note: string; pct?: number } {
  const done = run.items?.length ?? 0;
  const words = [done ? L(`${done} הושלמו`, `${done} done`) : L("עובד", "working")];
  if (!run.startedAt || !run.until || run.until <= now) return { note: words[0]! };
  return { note: `${words[0]} · ${L(`עוד עד ${eta((run.until - now) / 1000)}`, `up to ${eta((run.until - now) / 1000)} more`)}`, pct: passed(run.startedAt, run.until, now) };
}

/** One thing that runs now. */
export interface RunningItem {
  key: string;
  name: string;
  note: string;
  href: string;
  pct?: number | undefined;
  onStop?: () => Promise<unknown>;
}

/** @returns Everything that runs now, from the live answers and the downloads. */
export function useRunning(live: Live, refresh: () => void): RunningItem[] {
  const { conversations } = useLibrary();
  const downloads = useDownloads().filter((j) => ACTIVE.has(j.status));
  const post = (path: string) => () => api(path, { method: "POST", body: {} }).then(refresh);
  const now = Date.now();
  const selfWork = live.selfWork?.status === "running" ? live.selfWork : undefined;
  return [
    ...(selfWork ? [{ key: "self", name: L("עבודה עצמית", "Self-work"), href: "#/self-work", ...selfWorkProgress(selfWork, now), onStop: post("/api/self-work/stop") }] : []),
    ...Object.keys(live.activity).filter((id) => live.activity[id]!.status === "running").map((id) => ({
      key: id, name: conversations.find((c) => c.id === id)?.title ?? L("שיחה", "Chat"), href: `#/c/${id}`,
      note: `${L("עונה", "answering")} · ${eta((now - live.activity[id]!.since) / 1000)}`, onStop: post(`/api/conversations/${id}/stop`),
    })),
    // A Gemini run cannot be stopped from here (the same as on the task's own page).
    ...live.tasks.map((x) => ({ key: x.id, name: x.title, href: `#/task-inbox/${x.id}`, ...taskProgress(x.startedAt, live.eta?.[x.id]?.etaAt, now), ...(x.runBy === "gemini" ? {} : { onStop: post(`/api/task-inbox/tasks/${x.id}/stop`) }) })),
    // Stopping a download pauses it: it goes on from the same place (Downloads page).
    ...downloads.map((j) => ({ key: j.id, name: j.label, href: "#/downloads", note: j.etaSeconds ? left(j.etaSeconds * 1000) : L("מוריד", "downloading"), ...(j.total ? { pct: Math.round((j.received / j.total) * 100) } : {}), onStop: post(`/api/downloads/${j.id}/pause`) })),
  ];
}

/** The one line: "Running now · name (+N)" and its note; a tap opens every item with its progress and Stop. */
export function RunningLine({ items }: { items: RunningItem[] }) {
  const [open, setOpen] = useState(false);
  const first = items[0];
  if (!first) return null;
  return (
    <div className="hm-run">
      <Button className="hm-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="hm-dot" aria-hidden="true" />
        {/* The name is cut at its own end, so an English name in the Hebrew line keeps its start. */}
        <span className="hm-one hm-named"><span>{L("רץ עכשיו", "Running now")} ·</span><span className="hm-name" dir="auto">{first.name}</span></span>
        {items.length > 1 && <span className="hm-muted">+{items.length - 1}</span>}
        <span className="hm-muted hm-note">{first.note}</span>
      </Button>
      {open && items.map((x) => (
        <Card key={x.key} className="hm-accent">
          <div className="hm-row">
            <a className="hm-grow hm-title" href={x.href} dir="auto">{x.name}</a>
            <span className="pill">{x.note}</span>
            {x.onStop && <Button onClick={() => void x.onStop!().catch((e: Error) => toast(e.message))}>{L("עצור", "Stop")}</Button>}
          </div>
          {x.pct !== undefined && <progress className="home-bar" max={100} value={x.pct} aria-label={x.name} />}
        </Card>
      ))}
    </div>
  );
}
