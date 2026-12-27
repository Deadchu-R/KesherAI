import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { onReach, serverReach, type ServerReach } from "./server-busy";
import { Card } from "./ui/Look";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** How often the strip asks whether the server answers again (ms). */
const CHECK_MS = 3_000;

/**
 * A small strip at the top while KesherAI on the computer does not answer (busy with heavy work, or its server
 * restarting): says so in plain words and checks by itself until it answers, then goes away. Works the same on the
 * computer and on the phone (remote), at 390 px too.
 */
export function ServerBusy() {
  const [reach, setReach] = useState<ServerReach>(serverReach().state);
  useEffect(() => {
    const stop = onReach(setReach);
    return () => {
      stop();
    };
  }, []);
  /** The "Try now" button: one health check at once (an answer clears the strip, api.ts reports it). */
  const [checking, setChecking] = useState(false);
  const retry = () => {
    setChecking(true);
    void api("/api/health", { signal: AbortSignal.timeout(5_000) }).catch(() => undefined).finally(() => setChecking(false));
  };
  useEffect(() => {
    // "slow" means the server does answer, only late: no extra checks on top of its work (the button asks once).
    if (reach === "ok" || reach === "slow") return;
    // Any answer, even an error status, means the server is back (api.ts reports it).
    const id = setInterval(() => void api("/api/health", { signal: AbortSignal.timeout(5_000) }).catch(() => undefined), CHECK_MS);
    return () => clearInterval(id);
  }, [reach]);
  if (reach === "ok") return null;
  const text = reach === "slow"
    ? L("המחשב עסוק (למשל מסיים עדכון). הנתונים נטענים לאט, אין צורך לעשות כלום.", "The computer is busy (for example finishing an update). Data is loading slowly; nothing is lost.")
    : reach === "timeout"
    ? L("המחשב עסוק ולא עונה כרגע. מנסה שוב לבד…", "The computer is busy and not answering right now. Retrying by itself…")
    : L("אין חיבור ל-KesherAI במחשב. מתחבר מחדש לבד…", "No connection to KesherAI on the computer. Reconnecting by itself…");
  return (
    <Card variant="card"
      className="row small server-busy" data-reach={reach}
      role="status"
      aria-live="polite"
      style={{ position: "fixed", top: "max(8px, env(safe-area-inset-top))", left: "50%", transform: "translateX(-50%)", zIndex: 30, maxWidth: "calc(100vw - 24px)", gap: "var(--sp-2)", padding: "6px 12px", overflowWrap: "anywhere", boxShadow: "0 2px 10px rgba(0,0,0,0.35)" }}
    >
      <span className="spinner" aria-hidden style={{ width: 14, height: 14, flex: "none" }} />
      <span style={{ minWidth: 0 }}>{text}</span>
      <Button className="chip-text" onClick={retry} disabled={checking} style={{ flex: "none" }}>{L("נסה עכשיו", "Try now")}</Button>
    </Card>
  );
}
