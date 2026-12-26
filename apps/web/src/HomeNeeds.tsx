/**
 * "Needs me" (PersonalHome): the approvals, questions and other waits, by category, with the "I have 5 minutes" filter.
 * The Home's block and the chat's "my screen" card both show it; answering is its own API call, no model.
 */
import { useEffect, useState } from "react";
import type { WaitItem, WaitKind } from "@kesher/shared";
import { api } from "./api";
import { startPolling } from "./poll";
import { getLocale } from "./i18n";
import { toast } from "./library";
import { answerApproval, L, type InboxApproval } from "./pages/InboxBell";
import { waitedWords, waitKindWords } from "./who-waits-view";
import { byImportance, filterNeeds, needsOf, TOP_NEEDS, type Need } from "./home-needs";
import { Card, SectionHeading } from "./ui/Look";

/** @returns What waits for the user now, how many partial results Claude reviews, and a reload for after an answer. */
export function useNeeds(): { needs: Need[]; withClaude: number; refresh: () => void } {
  const [approvals, setApprovals] = useState<InboxApproval[]>([]);
  const [waits, setWaits] = useState<WaitItem[]>([]);
  const [withClaude, setWithClaude] = useState(0);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    const stop = startPolling(() => Promise.all([
      api<InboxApproval[]>("/api/approvals").catch(() => undefined).then((a) => void (alive && setApprovals(Array.isArray(a) ? a : []))),
      // Approvals have their own cards, with Allow and Deny.
      api<WaitItem[]>("/api/inbox/waits").catch(() => undefined).then((w) => {
        if (!alive) return;
        const list = Array.isArray(w) ? w : [];
        setWaits(list.filter((x) => x.who === "roee" && x.what !== "approval"));
        setWithClaude(list.filter((x) => x.who !== "roee" && x.what === "review").length);
      }),
    ]).then(() => undefined), 5000, { whenHidden: "pause" });
    return () => {
      alive = false;
      stop();
    };
  }, [n]);
  return { needs: needsOf(approvals, waits), withClaude, refresh: () => setN((x) => x + 1) };
}

const took = (minutes: number) => L(`כ־${minutes} דק׳`, `about ${minutes} min`);

/** One waiting thing, with the way to answer it here. */
export function NeedCard({ need, refresh }: { need: Need; refresh: () => void }) {
  const he = getLocale() === "he";
  const a = need.approval;
  if (a) {
    const answer = (decision: "allow" | "deny") => void answerApproval(a, decision).then(refresh);
    return (
      <Card tone="warn">
        <b className="hm-title" dir="auto">{L("אישור", "Approve")}: {a.purpose || a.reason || a.tool}</b>
        <a className="hm-muted" href={a.kind === "chat" ? `#/c/${a.conversationId}` : "#/self-work"} dir="auto">{a.title || L("שיחה", "Chat")} · {took(need.minutes)} · {waitedWords(Date.parse(a.at) || 0, Date.now(), he)}</a>
        {a.preview && <pre className="hm-pre" dir="ltr" tabIndex={0}>{a.preview}</pre>}
        <div className="hm-row">
          <button type="button" className="primary" onClick={() => answer("allow")}>{L("אשר", "Allow")}</button>
          <button type="button" onClick={() => answer("deny")}>{L("דחה", "Deny")}</button>
        </div>
      </Card>
    );
  }
  const q = need.wait!;
  const reply = (text: string) =>
    void api(`/api/conversations/${q.ask!.conversationId}/answers/${q.ask!.questionId}`, { method: "POST", body: { text } }).then(refresh, (e: Error) => toast(e.message));
  return (
    <Card className="hm-accent">
      <b className="hm-title" dir="auto">{waitKindWords(q.what, he)}: {q.ask?.question ?? q.title}</b>
      <a className="hm-muted" href={q.link}>{q.ask && <><bdi>{q.title || L("שיחה", "Chat")}</bdi> · </>}{took(need.minutes)} · {waitedWords(q.since, Date.now(), he)}</a>
      <div className="hm-row">
        {q.ask?.options?.map((o) => <button key={o} type="button" dir="auto" onClick={() => reply(o)}>{o}</button>)}
        <a className="hm-open" href={q.link}>{q.what === "question" ? L("ענה", "Answer") : L("פתח", "Open")}</a>
      </div>
    </Card>
  );
}

/** One waiting thing as a thin row; a tap opens its card, with the full text and the way to answer. */
function NeedRow({ need, refresh }: { need: Need; refresh: () => void }) {
  const [open, setOpen] = useState(false);
  const he = getLocale() === "he";
  const a = need.approval;
  const q = need.wait;
  const label = a ? L("אישור", "Approve") : waitKindWords(q!.what, he);
  const text = a ? a.purpose || a.reason || a.tool : q!.ask?.question ?? q!.title;
  const since = a ? Date.parse(a.at) || 0 : q!.since;
  return (
    <>
      <button type="button" className="hm-need" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="hm-need-title"><b>{label}:</b><span dir="auto">{text}</span></span>
        <span className="hm-muted">{waitedWords(since, Date.now(), he)}</span>
      </button>
      {open && <NeedCard need={need} refresh={refresh} />}
    </>
  );
}

const KINDS: ReadonlyArray<[WaitKind, string, string]> = [
  ["approval", "אישורים", "Approvals"],
  ["question", "שאלות", "Questions"],
  ["review", "סקירות", "Reviews"],
  ["task", "משימות", "Tasks"],
];

/**
 * The block: the few most important as thin rows; "N more" opens the rest, with the categories that have something (each
 * a filter) and the 5-minute filter. `withClaude` results are not the user's to review, only linked.
 */
export function HomeNeeds({ needs, withClaude, refresh }: { needs: Need[]; withClaude: number; refresh: () => void }) {
  const [all, setAll] = useState(false);
  const [kind, setKind] = useState<WaitKind>();
  const [quick, setQuick] = useState(false);
  // A category that emptied does not stay picked.
  const picked = needs.some((n) => n.kind === kind) ? kind : undefined;
  const ranked = byImportance(needs);
  const shown = all ? filterNeeds(ranked, { kind: picked, quick }) : ranked.slice(0, TOP_NEEDS);
  const more = needs.length - TOP_NEEDS;
  return (
    <>
      <SectionHeading>{L("מחכה לך", "Waiting for you")}{needs.length ? ` · ${needs.length}` : ""}</SectionHeading>
      {all && needs.length > 0 && (
        <div className="hm-chips">
          {KINDS.map(([k, he, en]) => {
            const count = needs.filter((n) => n.kind === k).length;
            return count > 0 && <button key={k} type="button" className="hm-chip" aria-pressed={picked === k} onClick={() => setKind(picked === k ? undefined : k)}>{L(he, en)} <b>{count}</b></button>;
          })}
          <button type="button" className="hm-chip" aria-pressed={quick} onClick={() => setQuick(!quick)}>{L("יש לי 5 דקות", "I have 5 minutes")}</button>
        </div>
      )}
      {all && quick && needs.length > 0 && <p className="hm-muted">{L("מוצג רק מה שלוקח עד 5 דקות (הערכה).", "Showing only what takes up to 5 minutes (an estimate).")}</p>}
      {!needs.length && <Card><p className="hm-muted">{L("אין כרגע מה לאשר או לענות.", "Nothing to approve or answer right now.")}</p></Card>}
      {shown.map((n) => <NeedRow key={n.key} need={n} refresh={refresh} />)}
      {more > 0 && <button type="button" className="hm-chip" aria-expanded={all} onClick={() => setAll(!all)}>{all ? L("להציג פחות", "Show less") : L(`עוד ${more}`, `${more} more`)}</button>}
      {withClaude > 0 && <p className="hm-muted"><a href="#/task-inbox">{L(`תוצאות חלקיות ש־Claude בודק: ${withClaude}`, `Partial results Claude reviews: ${withClaude}`)}</a></p>}
    </>
  );
}
