import { withLists } from "./safe-answer";
import { useEffect, useState } from "react";
import { api, isRemote } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface PhoneLog { name: string; head?: string }

/**
 * Settings → Phone: the logs the phone app sent to this computer (phone-log.js, "Send the log to the computer"),
 * newest first, with the text of the one that was opened. Only on the computer itself; elsewhere it shows nothing.
 */
export function PhoneLogsSection() {
  const [logs, setLogs] = useState<PhoneLog[] | null>(null);
  const [open, setOpen] = useState<{ name: string; text: string } | null>(null);
  const load = () => void api<unknown>("/api/phone/logs", { cache: "no-store" }).then((r) => setLogs(withLists<{ logs: PhoneLog[] }>(r, ["logs"])?.logs ?? null), () => setLogs(null));
  useEffect(() => { if (!isRemote()) load(); }, []);
  if (!logs) return null;
  const show = (name: string) => {
    if (open?.name === name) return setOpen(null);
    void api<{ text?: string }>(`/api/phone/logs/${encodeURIComponent(name)}?as=json`).then((r) => setOpen({ name, text: r.text ?? "" }), (e: Error) => toast(e.message));
  };
  return (
    <Card as="section" variant="card" className="stack">
      <div className="row">
        <h2 className="grow">{L("יומנים מהטלפון", "Logs from the phone")}</h2>
        <Button type="button" onClick={load}>{L("רענן", "Refresh")}</Button>
      </div>
      <p className="muted small">{L("מה אפליקציית הטלפון עשתה ומה נכשל, בלי תוכן הצ'אטים ובלי מפתחות. שולחים מהטלפון: הגדרות ← יומן הטלפון. נשמרים 20 האחרונים.", "What the phone app did and what failed, without chat text or keys. Send it from the phone: Settings, Phone log. The last 20 are kept.")}</p>
      {logs.length ? (
        <ul className="al-list">
          {logs.map((l) => (
            <li key={l.name} className="stack">
              <div className="row">
                <span className="grow" dir="ltr">{l.head || l.name}</span>
                <Button type="button" aria-expanded={open?.name === l.name} onClick={() => show(l.name)}>{open?.name === l.name ? L("סגור", "Close") : L("הצג", "Show")}</Button>
              </div>
              {open?.name === l.name && (
                <>
                  <pre dir="ltr" style={{ maxHeight: 320, overflow: "auto", whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{open.text}</pre>
                  <div className="row">
                    <Button type="button" onClick={() => void navigator.clipboard.writeText(open.text).then(() => toast(L("הועתק.", "Copied.")), (e: Error) => toast(e.message))}>{L("העתק", "Copy")}</Button>
                  </div>
                </>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="muted">{L("עוד לא נשלח יומן.", "No log was sent yet.")}</p>}
    </Card>
  );
}
