import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "../api";
import { getLocale, he$ } from "../i18n";
import { Button } from "../ui/Button";

/**
 * Number match for high-risk asks (packages/shared number-match.ts; the server decides which asks and checks the pick).
 * On the computer the card shows a 2-digit code. On the phone (or any other device) Approve stays off until the
 * matching number is picked among three; a wrong pick is a Deny. The code is never in a notification; the server
 * sends it only to a request from the computer itself.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What the server says about one ask (`GET /api/conversations/:id/approvals/:requestId/match`). */
interface MatchInfo {
  required: boolean;
  /** The ask's code was used or ended. */
  spent?: boolean;
  /** The code: only for a request from the computer. */
  code?: string;
  /** The three numbers to pick from (phone). */
  choices?: string[];
  /** Settings › Phone › block high-risk approvals: this HIGH-risk ask is approved on the computer only (Deny here). */
  phoneBlocked?: boolean;
}

/** What a card gets from {@link useNumberMatch}. */
export interface NumberMatch {
  /** Approve must stay off (a pick is needed and not made, or the code ended). */
  blocked: boolean;
  /** The card shows Deny only: a HIGH-risk ask on the phone while the "block high-risk approvals" setting is on. */
  denyOnly: boolean;
  /** Add to the approval's POST body. */
  body: { match?: string };
  /** The panel to show above the buttons (empty when no match is needed). */
  panel: ReactNode;
  /** Pass an error of the approval's POST: shows why the server refused. */
  fail: (err: unknown) => void;
}

/**
 * The number-match state of one waiting ask.
 *
 * @param convId - The conversation.
 * @param requestId - The ask.
 * @param pending - Whether the ask still waits (nothing is asked after it was answered).
 * @returns The gate for the Approve button, the panel to show, and an error hook.
 */
export function useNumberMatch(convId: string, requestId: string, pending: boolean): NumberMatch {
  const [info, setInfo] = useState<MatchInfo>({ required: false });
  const [picked, setPicked] = useState<string>();
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!pending) return;
    let on = true;
    // An older computer without this route answers 404: no match needed.
    api<MatchInfo>(`/api/conversations/${convId}/approvals/${requestId}/match`).then((i) => on && setInfo(i)).catch(() => undefined);
    return () => {
      on = false;
    };
  }, [convId, requestId, pending]);
  const onPc = !!info.code;
  const denyOnly = !!info.phoneBlocked;
  const blocked = denyOnly || (info.required && !onPc && (!!info.spent || !picked));
  const fail = (e: unknown) => {
    if (!(e instanceof ApiError)) return;
    if (e.status === 403 && (e.body as { denied?: boolean } | undefined)?.denied) setErr(L("המספר שגוי: הבקשה נדחתה.", "Wrong number: the ask was denied."));
    else if (e.status === 403 && (e.body as { desktopOnly?: boolean } | undefined)?.desktopOnly) setErr(L("אישור פעולה מסוכנת רק מהמחשב", "High-risk steps are approved on the computer only"));
    else if (e.status === 409) setErr(L("הקוד פג תוקף או נוצל. דחו, או בקשו שוב במחשב.", "That code ended or was used. Deny, or ask again on the computer."));
    else if (e.status === 428) setErr(L("בחרו קודם את המספר שמוצג במחשב.", "Pick the number shown on the computer first."));
  };
  let panel: ReactNode = null;
  if (denyOnly) {
    panel = (
      <p className="nm-box small" role="note" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {L("אישור פעולה מסוכנת רק מהמחשב", "High-risk steps are approved on the computer only")}
      </p>
    );
  } else if (info.required && onPc) {
    panel = (
      <div className="nm-box" role="group" aria-label={L("קוד לאישור מהטלפון", "Code for approving from the phone")}>
        <span className="muted small">{L("קוד לאישור מהטלפון", "Code for approving from the phone")}</span>
        <strong className="nm-code" dir="ltr">{info.code}</strong>
        <span className="muted small">{L("מוצג רק כאן. מי שמאשר מהטלפון צריך לבחור את המספר הזה.", "Shown only here. Whoever approves from the phone must pick this number.")}</span>
      </div>
    );
  } else if (info.required) {
    panel = (
      <div className="nm-box" role="group" aria-label={L("בחרו את המספר שמוצג במחשב", "Pick the number shown on the computer")}>
        <span className="small">{info.spent ? L("הקוד פג תוקף או נוצל.", "The code ended or was used.") : L("בקשה מסוכנת: בחרו את המספר שמוצג במחשב כדי לאשר.", "Risky ask: pick the number shown on the computer to approve.")}</span>
        {!info.spent && (
          <div className="nm-choices">
            {(info.choices ?? []).map((c) => (
              <Button key={c} className={picked === c ? "primary" : ""} aria-pressed={picked === c} onClick={() => { setPicked(c); setErr(""); }} dir="ltr">{c}</Button>
            ))}
          </div>
        )}
      </div>
    );
  }
  if (err) panel = <>{panel}<p className="error small nm-err" role="alert" dir="auto">{err}</p></>;
  return { blocked, denyOnly, body: picked && info.required && !onPc ? { match: picked } : {}, panel, fail };
}
