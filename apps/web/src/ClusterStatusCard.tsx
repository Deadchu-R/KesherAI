/**
 * Settings → Computer and graphics card: "My computers". Lists this computer and, once other computers of the user are
 * connected, how each is linked (cable, Wi-Fi, offline) and the room each has for a model; says in one line where a
 * big model would run. Read-only (names come from the discovered computers); data: GET /api/cluster/status (logic: @kesher/shared cluster-status). Nothing loads
 * a model. Works from the phone too (remote): one column, text wraps at 390 px.
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import type { ClusterStatus, NodeState } from "@kesher/shared";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Badge text for a link state. */
const STATE: Record<NodeState, () => string> = {
  self: () => L("המחשב הזה", "This computer"),
  wired: () => L("בכבל", "Cable"),
  wifi: () => L("ב-Wi-Fi", "Wi-Fi"),
  offline: () => L("לא מחובר", "Offline"),
};

/** The one-line summary for the placement decision (reason codes from planPlacement). */
function summary(s: ClusterStatus): string {
  const p = s.placement;
  if (p.kind === "single") return p.why === "fits" ? L("המודל רץ במחשב הזה.", "The model runs on this computer.") : L("המודל רץ במחשב אחר, כי רק בו יש מקום.", "The model runs on another computer: only it has room.");
  if (p.kind === "split") return L("המודל מתפצל בין המחשבים בכבל מהיר.", "The model is split across the computers on a fast cable.");
  if (p.why === "split-needs-wired-link") return L("יש מקום בסך הכול, אבל פיצול דורש חיבור בכבל. ב-Wi-Fi זה איטי מדי.", "There is room in total, but a split needs a cable. Wi-Fi is too slow.");
  if (p.why === "too-big") return L("המודל גדול מדי לכל המחשבים יחד.", "The model is too big for all computers together.");
  if (p.why === "game-running") return L("על מחשב רץ משחק, ולכן הוא לא מקבל עבודה כבדה.", "A game is running there, so it gets no heavy work.");
  if (p.why === "light-only") return L("יש רק מחשב קל, והוא לא מקבל עבודה כבדה.", "Only a light computer is online; it gets no heavy work.");
  return L("אין מחשב מחובר.", "No computer is online.");
}

/** Why the chat's own computer choice was refused, in plain words (cluster-choice.ts `ChoiceRefusal`). */
function refusedText(s: ClusterStatus): string {
  const who = s.choice === "here" ? L("המחשב הזה", "this computer") : L("המחשב שנבחר", "the chosen computer");
  const why: Record<NonNullable<ClusterStatus["refused"]>, string> = {
    "unknown-computer": L("הוא לא ברשימה או עוד לא דיווח על החומרה שלו", "it is not in the list or has not reported its hardware yet"),
    offline: L("הוא לא מחובר", "it is offline"),
    light: L("הוא מחשב נייד על סוללה", "it is a laptop on battery"),
    "game-running": L("משחק רץ בו עכשיו", "a game is running on it"),
    "too-small": L("אין בו מספיק מקום", "it does not have enough room"),
  };
  return L(`בחירת הצ'אט (${who}) לא התקבלה: ${why[s.refused!]}.`, `This chat's choice (${who}) was not used: ${why[s.refused!]}.`);
}

/** The "My computers" card. */
export function ClusterStatusCard() {
  const [s, setS] = useState<ClusterStatus | null>(null);
  useEffect(() => {
    let alive = true;
    void api<ClusterStatus>("/api/cluster/status").then((x) => alive && setS(x), () => undefined);
    return () => {
      alive = false;
    };
  }, []);
  if (!s) return null;
  return (
    <Card as="section" variant="card" className="stack cluster-status" aria-label={L("המחשבים שלי", "My computers")}>
      <h3>{L("המחשבים שלי", "My computers")}</h3>
      <ul className="task-picks-list">
        {s.rows.map((r) => (
          <li key={r.id} className="row">
            {r.name && <span className="small" dir="auto" style={{ minWidth: 0, overflowWrap: "anywhere" }}>{r.name}</span>}
            <span className="pill small">{STATE[r.state]()}</span>
            <span className="small muted" dir="ltr">{`${r.capacityGb} GB${r.rttMs !== undefined ? ` · ${r.rttMs} ms` : ""}`}</span>
            {r.light && <span className="pill small">{L("קל", "Light")}</span>}
            {r.busy && <span className="pill small">{L("משחק פעיל", "Game running")}</span>}
            {r.role === "part" && <span className="pill small">{L("חלק מהפיצול", "Part of the split")}</span>}
          </li>
        ))}
      </ul>
      {s.refused && <p className="small warn" dir="auto" role="status" style={{ overflowWrap: "anywhere" }}>{refusedText(s)}</p>}
      {s.multi ? <p className="small" dir="auto">{summary(s)}</p> : <p className="small muted" dir="auto">{L("יש כאן רק המחשב הזה. חיבור מחשב שני יאפשר להריץ מודלים גדולים יותר ביחד.", "Only this computer is here. Connecting a second computer will let bigger models run together.")}</p>}
    </Card>
  );
}
