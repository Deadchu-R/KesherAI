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
import { filterNeeds, needsOf, type Need } from "./home-needs";
import { Card, SectionHeading } from "./ui/Look";

/** @returns What waits for the user now, and a reload for after an answer. */
export function useNeeds(): { needs: Need[]; refresh: () => void } {
  const [approvals, setApprovals] = useState<InboxApproval[]>([]);
  const [waits, setWaits] = useState<WaitItem[]>([]);
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    const stop = startPolling(() => Promise.all([
      api<InboxApproval[]>("/api/approvals").catch(() => undefined).then((a) => void (alive && setApprovals(Array.isArray(a) ? a : []))),
      // Approvals have their own cards, with Allow and Deny.
      api<WaitItem[]>("/api/inbox/waits").catch(() => undefined).then((w) => void (alive && setWaits(Array.isArray(w) ? w.filter((x) => x.who === "roee" && x.what !== "approval") : []))),
    ]).then(() => undefined), 5000, { whenHidden: "pause" });
    return () => {
      alive = false;
      stop();
    };
  }, [n]);
  return { needs: needsOf(approvals, waits), refresh: () => setN((x) => x + 1) };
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

const KINDS: ReadonlyArray<[WaitKind, string, string]> = [
  ["approval", "אישורים", "Approvals"],
  ["question", "שאלות", "Questions"],
  ["review", "סקירות", "Reviews"],
  ["task", "משימות", "Tasks"],
];

/** The block: the categories that have something (each a filter), the 5-minute filter, and the cards. */
export function HomeNeeds({ needs, refresh }: { needs: Need[]; refresh: () => void }) {
  const [kind, setKind] = useState<WaitKind>();
  const [quick, setQuick] = useState(false);
  // A category that emptied does not stay picked.
  const picked = needs.some((n) => n.kind === kind) ? kind : undefined;
  const shown = filterNeeds(needs, { kind: picked, quick });
  return (
    <>
      <SectionHeading>{L("מחכה לך", "Waiting for you")}{needs.length ? ` · ${needs.length}` : ""}</SectionHeading>
      {needs.length > 0 && (
        <div className="hm-chips">
          {KINDS.map(([k, he, en]) => {
            const count = needs.filter((n) => n.kind === k).length;
            return count > 0 && <button key={k} type="button" className="hm-chip" aria-pressed={picked === k} onClick={() => setKind(picked === k ? undefined : k)}>{L(he, en)} <b>{count}</b></button>;
          })}
          <button type="button" className="hm-chip" aria-pressed={quick} onClick={() => setQuick(!quick)}>{L("יש לי 5 דקות", "I have 5 minutes")}</button>
        </div>
      )}
      {quick && needs.length > 0 && <p className="hm-muted">{L("מוצג רק מה שלוקח עד 5 דקות (הערכה).", "Showing only what takes up to 5 minutes (an estimate).")}</p>}
      {!needs.length && <Card><p className="hm-muted">{L("אין כרגע מה לאשר או לענות.", "Nothing to approve or answer right now.")}</p></Card>}
      {shown.map((n) => <NeedCard key={n.key} need={n} refresh={refresh} />)}
    </>
  );
}
