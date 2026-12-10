import { useState } from "react";
import { api } from "../api";
import { clipboardWrite } from "../clipboard";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What GET /api/companion/connection answers (routes/companion.ts): the address, and never the key. */
interface Connection { available: boolean; address?: string; canReveal: boolean }

/** The dots shown in place of the key (its real length is not shown). */
export const KEY_MASK = "••••••••••••••••";

/**
 * "Connection": the Companion's local address (127.0.0.1) and its key, for a local tool that talks to the Companion
 * (the key is in `companion.json`; every call must send it as `Authorization: Bearer`). The key is masked; Show and Copy
 * fetch it from the PC only on request, and only on the computer itself (over remote the server refuses, so the card
 * says so). The live line is the Companion's own status, which the page already polls. The key is never logged.
 *
 * @param props - `connection`: the address answer (null while loading); `live`: whether the Companion answers now.
 */
export function CompanionConnection({ connection, live }: { connection: Connection | null; live: boolean | null }) {
  const [shown, setShown] = useState("");
  const [busy, setBusy] = useState(false);
  if (!connection?.available || !connection.address) return null;

  /** Asks the PC for the key once; null when it was refused (the message is shown). */
  async function fetchKey(): Promise<string | null> {
    setBusy(true);
    try {
      return (await api<{ key: string }>("/api/companion/connection/key", { method: "POST" })).key;
    } catch (e) {
      toast((e as Error).message);
      return null;
    } finally {
      setBusy(false);
    }
  }
  const toggle = async () => {
    if (shown) return setShown("");
    setShown((await fetchKey()) ?? "");
  };
  const copy = async (what: "address" | "key") => {
    const text = what === "address" ? connection.address! : await fetchKey();
    if (text) void clipboardWrite(text).then(() => toast(L("הועתק", "Copied")), () => undefined);
  };
  const status = live === null ? L("בודק…", "Checking…") : live ? L("מחובר ועונה", "Connected, answering") : L("לא עונה", "Not answering");
  return (
    <section className="card stack" aria-label={L("חיבור מקומי", "Local connection")}>
      <strong>{L("חיבור מקומי", "Local connection")}</strong>
      <div className="row small"><span className="muted grow">{L("מצב", "Status")}</span><strong role="status">{status}</strong></div>
      <div className="row small" style={{ flexWrap: "wrap", gap: 8 }}>
        <span className="muted">{L("כתובת", "Address")}</span>
        <code dir="ltr" style={{ flex: "1 1 12em", minWidth: 0, overflowWrap: "anywhere" }}>{connection.address}</code>
        <button type="button" onClick={() => void copy("address")}>{L("העתק", "Copy")}</button>
      </div>
      {connection.canReveal ? (
        <div className="row small" style={{ flexWrap: "wrap", gap: 8 }}>
          <span className="muted">{L("מפתח", "Key")}</span>
          <code dir="ltr" style={{ flex: "1 1 12em", minWidth: 0, overflowWrap: "anywhere" }}>{shown || KEY_MASK}</code>
          <button type="button" disabled={busy} aria-pressed={!!shown} onClick={() => void toggle()}>{shown ? L("הסתר", "Hide") : L("הצג", "Show")}</button>
          <button type="button" disabled={busy} onClick={() => void copy("key")}>{L("העתק", "Copy")}</button>
        </div>
      ) : (
        <p className="muted small">{L("המפתח מוצג ומועתק רק במחשב עצמו, לא מרחוק.", "The key is shown and copied only on the computer itself, not over remote.")}</p>
      )}
      <p className="muted small">{L("כלי מקומי שולח אותו בכותרת Authorization: Bearer. שמרו אותו בסוד.", "A local tool sends it in the Authorization: Bearer header. Keep it secret.")}</p>
    </section>
  );
}
