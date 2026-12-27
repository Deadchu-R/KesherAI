import { useEffect, useState } from "react";
import { api, isRemote } from "../api";
import { getLocale } from "../i18n";
import { historyCache, historyKey, onHistorySync, searchCached, syncHistoryNow, type HistoryKind } from "../history-cache";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** One line of the list, from the PC or from the phone's copy. */
interface Line {
  kind: HistoryKind;
  id: string;
  title: string;
  updatedAt: string;
  snippet?: string;
}

const KIND_ICON: Record<HistoryKind, string> = { chat: "💬", task: "📋", research: "🔎" };

/**
 * A time as the person reads it: HH:MM today, else the date with it.
 *
 * @param ms - Milliseconds since 1970.
 */
function whenText(ms: number): string {
  const d = new Date(ms);
  const loc = getLocale() === "he" ? "he-IL" : "en-GB";
  const time = d.toLocaleTimeString(loc, { hour: "2-digit", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString(loc, { day: "numeric", month: "numeric" })} ${time}`;
}

/**
 * The phone's own copy of the PC's history (history-cache.ts), in Settings › Phone: the newest chats, tasks and
 * research from the PC, or from the copy with a calm "offline copy, last synced HH:MM" line when the PC is out of
 * reach; how much is kept, a sync now and a clear. Shown only on the phone (the PC has the history itself).
 */
export function HistoryCacheCard() {
  const [lines, setLines] = useState<Line[] | null>(null);
  const [offline, setOffline] = useState(false);
  const [kept, setKept] = useState<{ rows: number; syncedAt?: number }>({ rows: 0 });
  const [open, setOpen] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [query, setQuery] = useState("");

  const readKept = async () => {
    const c = historyCache();
    const [heads, meta] = await Promise.all([c.heads(), c.getMeta()]);
    setKept({ rows: heads.length, syncedAt: meta?.syncedAt });
    return heads;
  };
  const load = async (q = query) => {
    try {
      const r = await api<{ items: Line[] }>(`/api/history?limit=20${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ""}`);
      setLines(r.items);
      setOffline(false);
    } catch {
      // The PC is out of reach: the newest rows of the phone's own copy, or a search in it.
      const heads = await readKept().catch(() => []);
      heads.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
      setLines(
        q.trim()
          ? await searchCached(historyCache(), q).catch(() => [])
          : heads.slice(0, 20).map((h) => ({ kind: h.kind, id: h.id, title: h.title, updatedAt: h.updatedAt })),
      );
      setOffline(true);
    }
  };
  useEffect(() => {
    if (!isRemote()) return;
    void load();
    void readKept().catch(() => undefined);
    return onHistorySync(() => void readKept().catch(() => undefined));
  }, []);
  if (!isRemote()) return null;

  const show = async (l: Line) => {
    const key = historyKey(l.kind, l.id);
    if (open?.key === key) return setOpen(null);
    const cached = await historyCache().get(key).catch(() => undefined);
    if (cached) return setOpen({ key, text: cached.text });
    const live = await api<{ text: string }>(`/api/history/${l.kind}/${encodeURIComponent(l.id)}`).catch(() => undefined);
    setOpen({ key, text: live?.text ?? L("לא נשמר בטלפון עדיין.", "Not kept on the phone yet.") });
  };
  const syncNow = () => {
    setBusy(true);
    setNote("");
    void syncHistoryNow()
      .then(() => load(), (e: Error) => setNote(e.message))
      .finally(() => setBusy(false));
  };
  const clear = () => {
    if (!confirm(L("למחוק את עותק ההיסטוריה מהטלפון? במחשב היא נשארת.", "Clear the history copy from this phone? It stays on the computer."))) return;
    void historyCache()
      .clear()
      .then(() => {
        setOpen(null);
        return readKept();
      })
      .catch((e: Error) => setNote(e.message));
  };

  return (
    <Card as="section" variant="card" className="stack">
      <h2>{L("היסטוריה בטלפון", "History on this phone")}</h2>
      <p className="muted small">
        {L(
          "שיחות, משימות ומחקרים מהמחשב נשמרים גם כאן, כדי לקרוא אותם כשהמחשב כבוי. רק השינויים עוברים. שיחות בגלישה בסתר לא נשמרות.",
          "Chats, tasks and research from the computer are kept here too, to read them when the computer is off. Only the changes travel. Incognito chats are never kept.",
        )}
      </p>
      {offline && (
        <p className="muted small" role="status">
          {kept.syncedAt
            ? L(`עותק לא מקוון, סונכרן לאחרונה ב־${whenText(kept.syncedAt)}`, `Offline copy, last synced ${whenText(kept.syncedAt)}`)
            : L("עותק לא מקוון (עוד לא סונכרן)", "Offline copy (not synced yet)")}
        </p>
      )}
      <form
        className="row"
        style={{ gap: 6 }}
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          void load(query);
        }}
      >
        <input
          type="search"
          value={query}
          dir="auto"
          style={{ flex: 1, minWidth: 0 }}
          aria-label={L("חיפוש בהיסטוריה", "Search the history")}
          placeholder={L("חיפוש בהיסטוריה", "Search the history")}
          onChange={(e) => {
            setQuery(e.target.value);
            if (!e.target.value) void load("");
          }}
        />
        <Button type="submit">{L("חיפוש", "Search")}</Button>
      </form>
      {lines && lines.length === 0 && <p className="muted small">{query.trim() ? L("לא נמצאו תוצאות.", "Nothing found.") : L("אין עדיין היסטוריה.", "No history yet.")}</p>}
      {lines && lines.length > 0 && (
        <ul className="stack" style={{ listStyle: "none", padding: 0, margin: 0, gap: 4 }}>
          {lines.map((l) => {
            const key = historyKey(l.kind, l.id);
            return (
              <li key={key} style={{ minWidth: 0 }}>
                <button type="button" className="ghost" style={{ width: "100%", height: "auto", display: "block", paddingBlock: 6, textAlign: "start", whiteSpace: "normal", overflowWrap: "anywhere" }} onClick={() => void show(l)} aria-expanded={open?.key === key}>
                  {KIND_ICON[l.kind]} <strong>{l.title || l.id}</strong> <span className="muted small">{whenText(Date.parse(l.updatedAt))}</span>
                  {l.snippet && <span dir="auto" className="muted small" style={{ display: "block" }}>{l.snippet}</span>}
                </button>
                {open?.key === key && (
                  <div className="small" dir="auto" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 300, overflow: "auto" }}>
                    {open.text}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <p className="muted small">
        {L(`בטלפון: ${kept.rows} פריטים`, `On this phone: ${kept.rows} items`)}
        {kept.syncedAt ? ` · ${L("סונכרן", "synced")} ${whenText(kept.syncedAt)}` : ""}
      </p>
      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
        <Button disabled={busy} onClick={syncNow}>{busy ? L("מסנכרן…", "Syncing…") : L("סנכרון עכשיו", "Sync now")}</Button>
        <Button disabled={busy || kept.rows === 0} onClick={clear}>{L("מחיקת העותק מהטלפון", "Clear the phone's copy")}</Button>
      </div>
      {note && <p className="error">{note}</p>}
    </Card>
  );
}
