import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { SECRET_MASK, SecretField } from "../ui/SecretField";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What GET /api/companion/connection answers (routes/companion.ts): the address, and never the key. */
interface Connection { available: boolean; address?: string; canReveal: boolean }

/** The dots shown in place of the key (its real length is not shown). */
export const KEY_MASK = SECRET_MASK;

/**
 * "Connection": the Companion's local address (127.0.0.1) and its key, for a local tool that talks to the Companion
 * (the key is in `companion.json`; every call must send it as `Authorization: Bearer`). The key is masked; Show and Copy
 * fetch it from the PC only on request, and only on the computer itself (over remote the server refuses, so the card
 * says so). Both lines are {@link SecretField}: left to right, named Copy buttons, "Copied" said through a polite
 * live region. The live line is the Companion's own status, which the page already polls. The key is never logged.
 *
 * @param props - `connection`: the address answer (null while loading); `live`: whether the Companion answers now.
 */
export function CompanionConnection({ connection, live }: { connection: Connection | null; live: boolean | null }) {
  if (!connection?.available || !connection.address) return null;

  /** Asks the PC for the key once; null when it was refused (the message is shown). */
  async function fetchKey(): Promise<string | null> {
    try {
      return (await api<{ key: string }>("/api/companion/connection/key", { method: "POST" })).key;
    } catch (e) {
      toast((e as Error).message);
      return null;
    }
  }
  const status = live === null ? L("בודק…", "Checking…") : live ? L("מחובר ועונה", "Connected, answering") : L("לא עונה", "Not answering");
  return (
    <Card as="section" variant="card" className="stack" aria-label={L("חיבור מקומי", "Local connection")}>
      <strong>{L("חיבור מקומי", "Local connection")}</strong>
      <div className="row small"><span className="muted grow">{L("מצב", "Status")}</span><strong role="status" aria-live="polite">{status}</strong></div>
      <SecretField label={L("כתובת", "Address")} value={connection.address} />
      {connection.canReveal ? (
        <SecretField label={L("מפתח", "Key")} secret load={fetchKey} />
      ) : (
        <p className="muted small">{L("המפתח מוצג ומועתק רק במחשב עצמו, לא מרחוק.", "The key is shown and copied only on the computer itself, not over remote.")}</p>
      )}
      <p className="muted small">{L("כלי מקומי שולח אותו בכותרת Authorization: Bearer. שמרו אותו בסוד.", "A local tool sends it in the Authorization: Bearer header. Keep it secret.")}</p>
    </Card>
  );
}
