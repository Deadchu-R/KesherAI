/**
 * The calm one-tap Install card for an optional part (a package the lean installer leaves out). One component for
 * every place: the chat (under the answer that needed it), the "something needs a part" host that any page shows
 * (DepMissingHost.tsx, also on the phone through remote), and Settings › Parts. It acts by itself through
 * `/api/installables/:id` (no model turn): the size is shown before anything downloads, then one tap installs it on
 * the computer, with progress, a calm failure with Try again, and "installed" when it is done. Inside a chat the
 * server also sends the chat "go on" when the install finishes.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { startPolling } from "./poll";
import type { InstallView } from "./chat/InstallOffer";
import { installSize } from "./chat/install-size";
import { depCardState, depPercent } from "./dep-missing";
import "./dep-install.css";
import { Button } from "./ui/Button.js";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * @param props.id - The installable's id (`dep-docx`…).
 * @param props.convId - The chat to continue after installing (only inside a chat).
 * @param props.onClose - Shows a Close button when it is given (the page-level host).
 * @param props.view - A view the caller already has (Settings › Parts loads them all at once).
 */
export function DepInstallCard({ id, convId, onClose, view }: { id: string; convId?: string; onClose?: () => void; view?: InstallView }) {
  const [info, setInfo] = useState<InstallView | null>(view ?? null);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState("");
  const load = useCallback(() => api<InstallView>(`/api/installables/${encodeURIComponent(id)}`).then(setInfo, () => undefined), [id]);
  useEffect(() => void (view ? setInfo(view) : load()), [id, view, load]);
  const state = depCardState(info, starting);
  // While it installs: ask the server how far it is (the card may be seen from the phone).
  useEffect(() => {
    if (state !== "installing") return;
    return startPolling(() => void load(), 1500, { whenHidden: "pause", skipFirst: true });
  }, [state, load]);
  useEffect(() => {
    if (info && (info.ready || info.busy || info.error)) setStarting(false);
  }, [info]);
  const name = info ? (getLocale() === "he" ? he$(info.he) : info.en) : "";
  const press = async () => {
    setStarting(true);
    setProblem("");
    try {
      setInfo(await api<InstallView>(`/api/installables/${encodeURIComponent(id)}/install`, {
        method: "POST",
        body: { ...(convId ? { chatId: convId } : {}), continueText: L(`הותקן: ${name}. תמשיך בבקשה הקודמת שלי.`, `Installed: ${name}. Please go on with my request.`) },
      }));
    } catch (e) {
      setProblem((e as Error).message);
      setStarting(false);
    }
  };
  if (!info) return <Card variant="bare" className="dep-card" role="status"><span className="muted">…</span></Card>;
  const size = installSize(info);
  const pct = depPercent(info.progress);
  const fail = problem || info.error || "";
  return (
    <Card variant="bare" className={`dep-card ${state}`} role="status" aria-live="polite">
      <div className="dep-head">
        <span aria-hidden>📦</span>
        <strong dir="auto" className="dep-title">
          {state === "ready" ? L(`${name} מותקן`, `${name} is installed`) : state === "installing" ? L(`מתקין את ${name}…`, `Installing ${name}…`) : L(`${name} צריך הורדה קטנה אחת`, `${name} needs one small download`)}
        </strong>
      </div>
      <p className="dep-about muted small" dir="auto">{getLocale() === "he" ? he$(info.aboutHe) : info.aboutEn}</p>
      {state === "idle" || state === "failed" ? (
        <p className="dep-size small" dir="auto">{L("גודל ההורדה", "Download size")}: <bdi>{size}</bdi> · {L("יורד פעם אחת ונשאר", "downloads once and stays")}</p>
      ) : null}
      {state === "installing" && (
        <div className="dep-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={L("התקדמות ההתקנה", "Install progress")}>
          <div className="dep-track"><div className="dep-bar" style={{ width: `${pct}%` }} /></div>
          <span className="small"><bdi>{pct}%</bdi> · <bdi>{size}</bdi></span>
        </div>
      )}
      {state === "failed" || problem ? (
        <p className="dep-fail small" dir="auto">{L("ההתקנה לא הצליחה, ושום דבר לא שונה.", "The install did not work, and nothing was changed.")} {fail}</p>
      ) : null}
      {state === "ready" && <p className="dep-done small" dir="auto">{convId ? L("הצ'אט ממשיך לבד.", "The chat goes on by itself.") : L("אפשר לנסות שוב עכשיו.", "You can try again now.")}</p>}
      <div className="row wrap">
        {(state === "idle" || state === "failed") && (
          <Button variant="primary" type="button" disabled={starting} onClick={() => void press()}>
            {state === "failed" ? L("לנסות שוב", "Try again") : L("התקנה", "Install")}
          </Button>
        )}
        {onClose && <Button type="button" onClick={onClose}>{L("סגירה", "Close")}</Button>}
      </div>
    </Card>
  );
}
