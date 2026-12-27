/**
 * A Figma file's comments (the FigmaComments* boards): open and resolved threads, a reply under each one and a new
 * comment, on the computer and on a paired phone. Used by the page (`#/figma-comments`) and by the chat's surface.
 * Every action is its own API call, never a chat message.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { toast } from "./library";
import { getLocale, he$ } from "./i18n";
import { Segmented } from "./ui/Segmented";
import { EmptyState, ErrorRetry, LoadingRows } from "./ui/StateViews";
import { ago } from "./logs-view";
import { figmaHref, fileNameOf, filtered, threadsOf, type Comment, type Filter, type Thread } from "./figma-comments-view";
import { Button } from "./ui/Button.js";
import { Card } from "./ui/Look";

/** Hebrew or English by the app's language. */
export const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

const LINK_KEY = "kesher.figmaLink";

/** @returns The Figma file link used last on this device, or "". */
export function savedLink(): string {
  try {
    return localStorage.getItem(LINK_KEY) ?? "";
  } catch {
    return "";
  }
}

/** Reads a file's comments again whenever the link changes or on `reload`. */
export function useComments(link: string): { list: Comment[] | null; error: string; reload: () => void } {
  // Kept with the link they were read for: another file's comments are never shown (or replied to) under this one.
  const [read, setRead] = useState<{ link: string; list: Comment[] | null; error: string }>({ link, list: null, error: "" });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!link) return;
    let on = true;
    setRead((r) => ({ link, list: r.link === link ? r.list : null, error: "" }));
    void api<{ comments: Comment[] }>("/api/figma/comments", { method: "POST", body: { link } }).then(
      (r) => on && setRead({ link, list: r.comments, error: "" }),
      (e: Error) => on && setRead((old) => ({ ...old, error: e.message || "error" })),
    );
    return () => {
      on = false;
    };
  }, [link, n]);
  const reload = useCallback(() => setN((v) => v + 1), []);
  const current = read.link === link;
  return { list: current ? read.list : null, error: current ? read.error : "", reload };
}

/** A text box with a Send button: a new comment, or a reply to `replyTo`. */
function Compose({ link, replyTo, onSent }: { link: string; replyTo?: string; onSent: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const label = replyTo ? L("תשובה", "Reply") : L("תגובה חדשה בקובץ", "New comment on the file");
  const send = () => {
    setBusy(true);
    void api("/api/figma/comment", { method: "POST", body: { link, message: text, ...(replyTo ? { replyTo } : {}) } })
      .then(() => {
        setText("");
        onSent();
      }, (e: Error) => toast(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <div className="stack">
      <textarea rows={2} dir="auto" maxLength={2000} value={text} autoFocus={!!replyTo} onChange={(e) => setText(e.target.value)} aria-label={label} placeholder={replyTo ? L("כתוב תשובה…", "Write a reply…") : L("כתוב תגובה…", "Write a comment…")} />
      <div className="row">
        <span className="muted small grow">{L("תפורסם ב-Figma בשם מי שחיבר את האסימון.", "Posted to Figma as the owner of the token.")}</span>
        <Button variant="primary" type="button" disabled={busy || !text.trim()} onClick={send}>{busy ? "…" : L("פרסם", "Post")}</Button>
      </div>
    </div>
  );
}

function Line({ c }: { c: Comment }) {
  const at = Date.parse(c.createdAt);
  return (
    <>
      <div className="row">
        <strong className="grow" dir="auto">{c.author}</strong>
        <span className="muted small">{Number.isFinite(at) ? ago(at, getLocale() === "he") : ""}</span>
      </div>
      <div dir="auto" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{c.message}</div>
    </>
  );
}

function ThreadCard({ t, link, reload }: { t: Thread; link: string; reload: () => void }) {
  const [replying, setReplying] = useState(false);
  const href = figmaHref(link, t.node);
  const replies = t.replies.map((r) => <Card variant="card" key={r.id} className="stack"><Line c={r} /></Card>);
  return (
    <Card variant="card" className="stack">
      <Line c={t} />
      <span className={`pill${t.resolved ? " good" : " warn"}`} style={{ alignSelf: "flex-start" }}>{t.resolved ? L("נפתר", "Resolved") : L("פתוח", "Open")}</span>
      {t.replies.length === 1 && replies}
      {t.replies.length > 1 && (
        <details>
          <summary className="muted small">{L(`${t.replies.length} תשובות`, `${t.replies.length} replies`)}</summary>
          <div className="stack">{replies}</div>
        </details>
      )}
      <div className="row">
        <Button type="button" aria-expanded={replying} onClick={() => setReplying((v) => !v)}>{L("השב", "Reply")}</Button>
        {href && <a className="button" href={href} target="_blank" rel="noreferrer">{L("פתח ב-Figma", "Open in Figma")}</a>}
      </div>
      {replying && <Compose link={link} replyTo={t.id} onSent={() => { setReplying(false); reload(); }} />}
    </Card>
  );
}

/** The error card: what Figma said, and the two ways out. */
export function FigmaError({ why, retry }: { why: string; retry: () => void }) {
  return (
    <div className="stack">
      <ErrorRetry what={L("לא הצלחנו לקרוא מ-Figma.", "Could not read from Figma.")} why={why} onRetry={retry} />
      <a href="#/settings/appearance">{L("חבר מחדש בהגדרות", "Reconnect in Settings")}</a>
    </div>
  );
}

/**
 * The screen's body.
 *
 * @param props - `initialLink`: the file to show (else the one used last on this device).
 */
export function FigmaCommentsBody({ initialLink }: { initialLink?: string }) {
  const [link, setLink] = useState(() => initialLink || savedLink());
  const [draft, setDraft] = useState(link);
  const [filter, setFilter] = useState<Filter>("open");
  const { list, error, reload } = useComments(link);
  const threads = threadsOf(list ?? []);
  const shown = filtered(threads, filter);
  const open = filtered(threads, "open").length;
  const show = () => {
    const v = draft.trim();
    setLink(v);
    try {
      localStorage.setItem(LINK_KEY, v);
    } catch {
      // private window: kept until the page closes
    }
    if (v === link) reload();
  };
  return (
    <div className="stack">
      <form className="row" onSubmit={(e) => { e.preventDefault(); show(); }}>
        <input className="grow mono" dir="ltr" value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="https://www.figma.com/design/…" aria-label={L("קישור לקובץ בפיגמא", "Link to a Figma file")} />
        <Button type="submit" disabled={!draft.trim()}>{link && draft.trim() === link ? L("↻ רענון", "↻ Refresh") : L("הצג", "Show")}</Button>
      </form>
      {!link ? (
        <EmptyState text={L("הדבק קישור לקובץ Figma כדי לראות את התגובות.", "Paste a Figma file's link to see its comments.")} />
      ) : error ? (
        <FigmaError why={error} retry={reload} />
      ) : !list ? (
        <LoadingRows what={L("את התגובות", "the comments")} rows={3} />
      ) : (
        <>
          {fileNameOf(link) && <span className="muted small" dir="ltr" style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>{fileNameOf(link)}</span>}
          <Card variant="card" className="stack">
            <strong>{L("תגובה חדשה בקובץ", "New comment on the file")}</strong>
            <Compose link={link} onSent={reload} />
          </Card>
          <Segmented<Filter>
            aria-label={L("אילו תגובות", "Which comments")}
            value={filter}
            onChange={setFilter}
            options={[
              { id: "open", label: `${L("פתוחות", "Open")} · ${open}` },
              { id: "resolved", label: `${L("נפתרו", "Resolved")} · ${threads.length - open}` },
              { id: "all", label: L("הכול", "All") },
            ]}
          />
          {shown.length ? shown.map((t) => <ThreadCard key={t.id} t={t} link={link} reload={reload} />) : <EmptyState text={L("אין תגובות כאן.", "No comments here.")} />}
        </>
      )}
    </div>
  );
}

/** The page `#/figma-comments`. */
export function FigmaCommentsPage() {
  return (
    <div className="page stack">
      <h1>{L("תגובות Figma", "Figma comments")}</h1>
      <FigmaCommentsBody />
    </div>
  );
}
