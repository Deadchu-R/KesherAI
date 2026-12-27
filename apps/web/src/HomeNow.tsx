/** The Home's opt-in "Now" and "Continue" blocks (PersonalHome). Nothing here needs a model. */
import { useLibrary } from "./library";
import { getLocale } from "./i18n";
import { L } from "./pages/InboxBell";
import { NeedCard } from "./HomeNeeds";
import { byImportance, type Need } from "./home-needs";
import type { TodayRow } from "./home-today";
import { Card, SectionHeading } from "./ui/Look";

/** Why the thing on top is on top. */
function reason(need: Need, now: number): string {
  const since = need.approval ? Date.parse(need.approval.at) || now : need.wait!.since;
  const min = Math.max(0, Math.round((now - since) / 60_000));
  return need.approval ? L(`הסוכן עצר ומחכה לך ${min} דק׳.`, `The agent stopped and has waited for you ${min} min.`) : L(`זה מחכה לתשובה שלך ${min} דק׳.`, `This has waited for your answer ${min} min.`);
}

/** The one most useful thing: the most important wait with why, else the next item of today. */
export function NowBlock({ needs, next, refresh, small }: { needs: Need[]; next?: TodayRow | undefined; refresh: () => void; small?: boolean }) {
  const top = byImportance(needs)[0];
  if (!top && !next) return null;
  return (
    <>
      <SectionHeading>{L("עכשיו", "Now")}</SectionHeading>
      {top ? (
        <>
          {!small && <p className="hm-muted">{L("למה", "Why")}: {reason(top, Date.now())}</p>}
          <NeedCard need={top} refresh={refresh} />
        </>
      ) : (
        <Card>
          <a className="hm-row hm-event" href={next!.href}>
            <span className="hm-grow" dir="auto">{next!.title}</span>
            {next!.at !== undefined && <span className="hm-muted" dir="ltr">{new Date(next!.at).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit" })}</span>}
          </a>
        </Card>
      )}
    </>
  );
}

/** Where the user left off: the last chats and code chats. */
export function ContinueBlock({ small }: { small?: boolean }) {
  const { conversations } = useLibrary();
  const last = [...conversations].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, small ? 1 : 3);
  if (!last.length) return null;
  return (
    <>
      <SectionHeading>{L("המשך מאיפה שעצרת", "Continue")}</SectionHeading>
      <Card>
        {last.map((c) => (
          <a key={c.id} className="hm-row hm-event" href={`#/c/${c.id}`}>
            <span className="hm-grow hm-one" dir="auto">{c.title}</span>
            <span className="pill">{c.kind === "code" ? L("קוד", "Code") : L("שיחה", "Chat")}</span>
          </a>
        ))}
      </Card>
    </>
  );
}
