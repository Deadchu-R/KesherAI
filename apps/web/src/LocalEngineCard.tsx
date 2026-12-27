import { useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Answer of `POST /api/providers/local-engine/test`. */
interface Probe { ok: boolean; why?: string; models: string[]; ms: number }

/** The sentence for each way an engine check can fail. */
const WHY: Record<string, [string, string]> = {
  "bad-url": ["הכתובת לא תקינה", "That address is not valid"],
  "not-local": ["רק המחשב הזה או מחשב ברשת הביתית (למשל 127.0.0.1 או 192.168.x.x)", "Only this computer or one on your home network (for example 127.0.0.1 or 192.168.x.x)"],
  unreachable: ["אין תשובה. הפעל את המנוע (KesherAI לא מפעיל אותו) ובדוק את הפורט", "No answer. Start the engine yourself (KesherAI never starts it) and check the port"],
  unauthorized: ["המנוע דורש מפתח, או שהמפתח שגוי", "The engine wants a key, or the key is wrong"],
  "not-openai": ["השרת ענה, אבל לא כמו שרת תואם OpenAI (/v1/models)", "The server answered, but not like an OpenAI-compatible server (/v1/models)"],
  "no-models": ["המנוע פועל אבל אין בו מודל טעון", "The engine is up but lists no model"],
};

/**
 * Connect an engine the user runs (llama.cpp, Ollama, Basalt, any OpenAI-compatible server) on this computer or on the
 * home network: address (and key), a test that lists its models, then add. It shows as "local"; KesherAI never starts it.
 * Works the same on the phone, because the PC does the test and the saving.
 *
 * @param props.onAdded - Called after the engine was added (the page reloads its list).
 */
export function LocalEngineCard({ onAdded }: { onAdded: () => void }) {
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [probe, setProbe] = useState<Probe | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function test() {
    setBusy(true); setError(""); setProbe(null);
    try {
      setProbe(await api<Probe>("/api/providers/local-engine/test", { method: "POST", body: { baseUrl: url, apiKey: key } }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function add() {
    setBusy(true); setError("");
    try {
      await api("/api/providers/local-engine", { method: "POST", body: { baseUrl: url, apiKey: key, name } });
      setUrl(""); setKey(""); setName(""); setProbe(null);
      onAdded();
    } catch (e) {
      const why = WHY[(e as Error).message];
      setError(why ? L(...why) : (e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const why = probe && !probe.ok ? WHY[probe.why ?? ""] : undefined;
  return (
    <Card as="section" variant="card" style={{ display: "flex", flexDirection: "column", gap: "var(--sp-3)", minWidth: 0 }}>
      <h2>{L("מנוע מקומי חיצוני", "External local engine")}</h2>
      <p className="muted small" style={{ overflowWrap: "anywhere" }}>
        {L("שרת תואם OpenAI שהפעלת בעצמך, במחשב הזה או ברשת הביתית. KesherAI לא מפעיל אותו ולא טוען ממנו מודל בזמן משחק.", "An OpenAI-compatible server you run yourself, on this computer or your home network. KesherAI never starts it, and sends it nothing while a game runs.")}
      </p>
      <div style={{ display: "grid", gap: "var(--sp-3)", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 180px), 1fr))" }}>
        <label>{L("כתובת", "Address")}<input dir="ltr" placeholder="127.0.0.1:8080" value={url} onChange={(e) => { setUrl(e.target.value); setProbe(null); }} /></label>
        <label>{L("שם (לא חובה)", "Name (optional)")}<input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
        <label>{L("מפתח (לא חובה)", "Key (optional)")}<input dir="ltr" type="password" autoComplete="off" value={key} onChange={(e) => setKey(e.target.value)} /></label>
      </div>
      <div className="row" style={{ flexWrap: "wrap" }}>
        <Button type="button" disabled={busy || !url.trim()} onClick={() => void test()}>{L("בדוק חיבור", "Test connection")}</Button>
        <Button variant="primary" type="button" disabled={busy || !url.trim()} onClick={() => void add()}>{L("הוסף", "Add")}</Button>
      </div>
      {probe?.ok && (
        <p className="good small" style={{ overflowWrap: "anywhere" }}>
          {L(`מחובר (${probe.ms} ms). מודלים: `, `Connected (${probe.ms} ms). Models: `)}<span dir="ltr">{probe.models.slice(0, 6).join(", ")}{probe.models.length > 6 ? ` +${probe.models.length - 6}` : ""}</span>
        </p>
      )}
      {why && <p className="error small" style={{ overflowWrap: "anywhere" }}>{L(...why)}</p>}
      {error && <p className="error small" style={{ overflowWrap: "anywhere" }}>{error}</p>}
    </Card>
  );
}
