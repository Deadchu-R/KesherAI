/**
 * Who waits on whom (the WhoWaitsInbox board): "Waiting for you" and "Waiting for agents", on the inbox page, on the
 * phone, and in the chat (`who_waits`). Reads `/api/inbox/waits` and `/api/inbox/members`; nothing needs a model.
 */
import { useState, type ReactNode } from "react";
import type { InboxMember, WaitItem } from "@kesher/shared";
import { api } from "./api";
import { getLocale } from "./i18n";
import { Segmented } from "./ui/Segmented";
import { L, StatusCard, StatusPanel, useLive } from "./StatusSurfaceShell";
import { loadState } from "./status-surfaces-view";
import { memberStateWords, waitedWords, waitKindWords } from "./who-waits-view";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { Card } from "./ui/Look";

const read = async () => {
  const [waits, members] = await Promise.all([api<WaitItem[]>("/api/inbox/waits"), api<InboxMember[]>("/api/inbox/members")]);
  return { waits, members };
};

/** The agents worth a row: something runs, waits in line, or its quota is out. */
const active = (members: readonly InboxMember[]) => members.filter((m) => m.state !== "free" || m.queued > 0);

function WaitCard({ w }: { w: WaitItem }) {
  const he = getLocale() === "he";
  return (
    <Card as="a" variant="card" className="stack" href={w.link}>
      <strong dir="auto">{waitKindWords(w.what, he)}: {w.title}</strong>
      <span className="muted small">{waitedWords(w.since, Date.now(), he)}</span>
    </Card>
  );
}

function Agents({ members }: { members: readonly InboxMember[] }) {
  const he = getLocale() === "he";
  const rows = active(members);
  if (!rows.length) return <p className="muted">{L("אין כרגע כלום אצל הסוכנים.", "Nothing is with the agents right now.")}</p>;
  return (
    <>
      {rows.map((m) => (
        <Card variant="card" key={m.id} className="row wrap">
          <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: "50%", background: `hsl(${m.hue} 70% 65%)` }} />
          <div className="stack grow" style={{ gap: 2, minWidth: 0 }}>
            <strong dir="auto">{he ? m.name.he : m.name.en}</strong>
            <span className="muted small" dir="auto">
              {[
                m.running ? L(`רץ: ${m.running}`, `Running: ${m.running}`) : "",
                m.queued ? L(`${m.queued} בתור`, `${m.queued} in line`) : "",
                m.until ? L(`חוזר ב-${new Date(m.until).toLocaleTimeString("he-IL", { hour: "2-digit", minute: "2-digit" })}`, `back at ${new Date(m.until).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`) : "",
              ].filter(Boolean).join(" · ")}
            </span>
          </div>
          <span className={`pill${m.state === "free" ? " good" : m.state === "busy" ? "" : " warn"}`}>{memberStateWords(m, he)}</span>
        </Card>
      ))}
    </>
  );
}

/**
 * The two sections.
 *
 * @param props - `children`: the page's own approval cards (with Allow / Deny) and `mine`, how many they are; without
 *   them every waiting item is a link to where it is answered.
 */
export function WhoWaits({ children, mine }: { children?: ReactNode; mine?: number }) {
  const [side, setSide] = useState<"you" | "agents">("you");
  const { data } = useLive(read, 5000);
  const waits = data?.waits ?? [];
  // The page's approval cards already show the approvals.
  const forYou = waits.filter((w) => w.who === "roee" && !(children !== undefined && w.what === "approval"));
  const others = waits.filter((w) => w.who !== "roee");
  const forAgents = others.length;
  const reviews = others.filter((w) => w.what === "review");
  return (
    <section className="stack">
      <Segmented<"you" | "agents">
        aria-label={L("מי מחכה למי", "Who waits on whom")}
        value={side}
        onChange={setSide}
        options={[
          { id: "you", label: `${L("מחכה לך", "Waiting for you")} · ${forYou.length + (mine ?? 0)}` },
          { id: "agents", label: `${L("מחכה לסוכנים", "With agents")} · ${forAgents}` },
        ]}
      />
      {side === "you" ? (
        <>
          {children}
          {forYou.map((w) => <WaitCard key={`${w.link}-${w.what}-${w.since}`} w={w} />)}
        </>
      ) : (
        <>
          {(active(data?.members ?? []).length > 0 || !reviews.length) && <Agents members={data?.members ?? []} />}
          {reviews.map((w) => <WaitCard key={`${w.link}-${w.since}`} w={w} />)}
        </>
      )}
    </section>
  );
}

const title = () => L("מי מחכה למי", "Who waits on whom");

/**
 * The chat's card: the counts and the first items.
 *
 * @param props - `item`.
 */
export function WhoWaitsCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const forYou = (data?.waits ?? []).filter((w) => w.who === "roee");
  return (
    <StatusCard item={item} icon="⏳" title={title()} state={loadState(data, error, false)} error={error} retry={reload} empty="" {...(data ? { stateWord: L(`${forYou.length} מחכים לך`, `${forYou.length} wait for you`), tone: forYou.length ? ("warn" as const) : ("good" as const) } : {})}>
      <div className="stack">
        {forYou.slice(0, 3).map((w) => <WaitCard key={`${w.link}-${w.what}-${w.since}`} w={w} />)}
        {data && <Agents members={active(data.members).slice(0, 3)} />}
      </div>
    </StatusCard>
  );
}

/**
 * The side panel.
 *
 * @param props - `full` / `onFull`.
 */
export function WhoWaitsPanel({ full, onFull }: SurfacePanelProps) {
  return (
    <StatusPanel icon="⏳" title={title()} full={full} onFull={onFull} className="who-waits-panel">
      <WhoWaits />
    </StatusPanel>
  );
}
