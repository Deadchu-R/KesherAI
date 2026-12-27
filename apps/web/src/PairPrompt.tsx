import { useEffect, useState } from "react";
import { api, isRemote } from "./api";
import { startPolling } from "./poll";
import { getLocale, he$ } from "./i18n";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Request { id: string; code: string; device: string; from: string; /** Its link was revoked earlier ("Revoke link"). */ blocked?: boolean }

/** On this computer: a phone that found it on the network asks to connect; the user allows or denies. */
export function PairPrompt() {
  const [reqs, setReqs] = useState<Request[]>([]);
  useEffect(() => {
    // Only the computer itself answers pairing requests (a phone's view never asks).
    let stop = isRemote();
    if (stop) return;
    let end = () => {};
    const load = () =>
      api<Request[]>("/api/pair").then(
        (r) => !stop && setReqs(r),
        () => {
          stop = true; // not this computer (a phone's view): nothing to ask
          end();
        },
      );
    // Keeps asking while the window is hidden or in the tray (every 15 s then), so a phone's pairing never stalls (poll.ts).
    end = startPolling(load, 3000, { hiddenMs: 15_000 });
    return () => {
      stop = true;
      end();
    };
  }, []);
  const r = reqs[0];
  if (!r) return null;
  const answer = (allow: boolean) => void api(`/api/pair/${r.id}`, { method: "POST", body: { allow } }).finally(() => setReqs((x) => x.filter((y) => y.id !== r.id)));
  return (
    <div className="dialog-backdrop" role="presentation">
      <Card variant="card" className="dialog stack" role="alertdialog" aria-modal="true" aria-labelledby="pair-title">
        <strong id="pair-title">{L(`"${r.device}" רוצה להתחבר למחשב הזה`, `"${r.device}" wants to connect to this computer`)}</strong>
        <p className="muted small">{L(`מהרשת: ${r.from}. אשר רק אם זה הטלפון שלך ומופיע עליו אותו קוד.`, `From the network: ${r.from}. Allow only if it is your phone and it shows the same code.`)}</p>
        {r.blocked && <p className="small danger-text" role="alert">{L("את הקישור של המכשיר הזה ניתקת וחסמת קודם. אשר רק אם אתה רוצה להחזיר אותו.", "You revoked this device's link earlier. Allow it only if you want it back.")}</p>}
        <p className="pair-code" dir="ltr">{r.code}</p>
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Button type="button" onClick={() => answer(false)}>{L("דחה", "Deny")}</Button>
          <Button variant="primary" type="button" onClick={() => answer(true)}>{L("אשר", "Allow")}</Button>
        </div>
      </Card>
    </div>
  );
}
