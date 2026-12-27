/**
 * "Refresh now" (the task inbox's Tasks and Research tabs): one tap checks everything at once instead of waiting for
 * the timers — the Gemini reader reads its chats (`POST /api/gemini-reader/run`), the inbox fetches its branch and
 * task states and reads Antigravity's quota again (`POST /api/task-inbox/sync` with `fresh`). The button shows
 * "Checking…" until the reader is done (at most 2 minutes), and beside it "Checked N minutes ago". Only API calls,
 * so it works the same on the phone over remote.
 */
import { useEffect, useRef, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { checkedAgo } from "./task-search";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The part of `GET /api/gemini-reader` this button reads. */
interface ReaderLite { running?: boolean; lastRunAt?: number }

/** How long the button waits for the reader to finish before it lets go (a read takes about a minute). */
const READ_WAIT_MS = 120_000;

/**
 * The button and its "last checked" line.
 *
 * @param props.onRefreshed - Called after the tap's calls answer and again when the reader is done (reload the page).
 * @param props.lastChecked - Another "last checked" time the page knows (the inbox's last fetch, ms); the newest wins.
 */
export function RefreshNow({ onRefreshed, lastChecked }: { onRefreshed?: () => void; lastChecked?: number | undefined }) {
  const [busy, setBusy] = useState(false);
  const [readAt, setReadAt] = useState<number | undefined>();
  const [doneAt, setDoneAt] = useState<number | undefined>();
  const [now, setNow] = useState(() => Date.now());
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    void api<ReaderLite>("/api/gemini-reader").then((r) => alive.current && setReadAt(r.lastRunAt), () => undefined);
    const t = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      alive.current = false;
      window.clearInterval(t);
    };
  }, []);
  const refresh = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const r = await Promise.allSettled([
        api("/api/gemini-reader/run", { method: "POST", body: {} }),
        api("/api/task-inbox/sync", { method: "POST", body: { fresh: true } }),
      ]);
      const failed = r.filter((x): x is PromiseRejectedResult => x.status === "rejected");
      if (failed.length === r.length) toast((failed[0]!.reason as Error).message);
      onRefreshed?.();
      // Wait for the reader's read to end (it answers at once and reads in the background).
      const until = Date.now() + READ_WAIT_MS;
      while (alive.current && Date.now() < until) {
        await new Promise((res) => setTimeout(res, 3000));
        const v = await api<ReaderLite>("/api/gemini-reader").catch(() => undefined);
        if (v?.lastRunAt) setReadAt(v.lastRunAt);
        if (!v?.running) break;
      }
    } finally {
      if (alive.current) {
        setBusy(false);
        setDoneAt(Date.now());
        setNow(Date.now());
        onRefreshed?.();
      }
    }
  };
  const last = Math.max(readAt ?? 0, doneAt ?? 0, lastChecked ?? 0) || undefined;
  const ago = checkedAgo(last, now);
  return (
    <span className="row refresh-now">
      <Button disabled={busy} aria-busy={busy} onClick={() => void refresh()}>{busy ? `⏳ ${L("בודק…", "Checking…")}` : `🔄 ${L("רענן עכשיו", "Refresh now")}`}</Button>
      <span className="small muted refresh-ago" aria-live="polite">{L(ago.he, ago.en)}</span>
    </span>
  );
}
