import { useEffect, useState } from "react";
import { getLocale, he$ } from "../i18n";
import { setParts, useParts, setSimple } from "../parts";
import { refreshPluginUi } from "../plugins";
import { toast } from "../library";
import { api } from "../api";
import { DepInstallCard } from "../DepInstallCard";
import type { InstallView } from "../chat/InstallOffer";
import "../dep-install.css";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * Settings → Parts: every part of KesherAI besides the chat, on or off.
 * Off parts leave the menu and stop running in the background; turning one
 * on downloads what it needs.
 */
export function PartsPage() {
  const { parts, simple } = useParts();
  const [busy, setBusy] = useState("");
  const he = getLocale() === "he";
  // The optional tools the lean installer leaves out: each has its own one-tap card (DepInstallCard).
  const [tools, setTools] = useState<InstallView[]>([]);
  useEffect(() => void api<InstallView[]>("/api/installables?folder=deps").then(setTools, () => undefined), []);
  const change = async (body: Parameters<typeof setParts>[0], key: string) => {
    setBusy(key);
    try {
      await setParts(body);
      await refreshPluginUi();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy("");
    }
  };
  const turn = (id: string, on: boolean, gb: number) => {
    if (on && gb >= 1 && !confirm(L(`להדליק? זה מוריד כ-${gb} GB (אפשר לעקוב בעיגול ההורדות).`, `Turn it on? It downloads about ${gb} GB (follow it in the downloads circle).`))) return;
    void change({ parts: { [id]: on } }, id);
  };
  return (
    <div className="page">
      <h1>{L("חלקי KesherAI", "Parts of KesherAI")}</h1>
      <p className="muted">{L("הצ'אט תמיד כאן. כל השאר הוא חלק שאפשר להדליק ולכבות: חלק כבוי יוצא מהתפריט, הכלים שלו לא מוצעים למודלים, ומה שהוא מריץ ברקע נעצר, כך שהוא לא תופס זיכרון. כשמדליקים חלק הוא מוריד את מה שהוא צריך ומתעדכן לבד.", "The chat is always here. Everything else is a part you can turn on and off: a part that is off leaves the menu, its tools are not offered to the models, and what it runs in the background stops, so it takes no memory. A part you turn on downloads what it needs and updates by itself.")}</p>
      {/* Simple mode (LM Studio's "User" mode): the menu shows chat, pictures, models and settings only. */}
      <Card as="label" variant="card" className="part-simple row">
        <span className="grow">
          <strong>{L("מצב פשוט", "Simple mode")}</strong>
          <span className="muted small"> {simple ? L("בתפריט רק צ'אט, תמונות, מודלים והגדרות. כל השאר ב\"כל הכלים\".", "The menu shows chat, pictures, models and settings only. Everything else is in All tools.") : L("התפריט מראה הכל.", "The menu shows everything.")}</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          checked={simple}
          disabled={busy === "simple"}
          onChange={(e) => {
            setBusy("simple");
            void setSimple(e.target.checked).catch((err: Error) => toast(err.message)).finally(() => setBusy(""));
          }}
          aria-label={L("מצב פשוט", "Simple mode")}
        />
      </Card>
      {simple && <Button variant="primary" type="button" disabled={!!busy} onClick={() => { setBusy("simple"); void setSimple(false).catch((err: Error) => toast(err.message)).finally(() => setBusy("")); }}>{L("הצג הכל", "Show everything")}</Button>}
      <div className="row">
        <Button type="button" disabled={!!busy} onClick={() => void change({ preset: "chat" }, "chat")}>{L("צ'אט בלבד (לכבות הכל)", "Only the chat (turn everything off)")}</Button>
        <Button
          type="button"
          disabled={!!busy}
          onClick={() => {
            const gb = parts.filter((p) => !p.on).reduce((n, p) => n + p.downloadGb, 0);
            if (gb >= 1 && !confirm(L(`להדליק הכל? זה מוריד כ-${gb.toFixed(0)} GB.`, `Turn everything on? It downloads about ${gb.toFixed(0)} GB.`))) return;
            void change({ preset: "all" }, "all");
          }}
        >{L("להדליק הכל", "Turn everything on")}</Button>
      </div>
      <div className="parts-grid">
        {parts.map((p) => (
          <Card as="label" variant="card" key={p.id} className={`part${p.on ? " on" : ""}`}>
            <div className="row">
              <span className="part-icon" aria-hidden>{p.icon}</span>
              <strong className="grow">{he ? p.title.he : p.title.en}</strong>
              <input type="checkbox" role="switch" checked={p.on} disabled={busy === p.id} onChange={(e) => turn(p.id, e.target.checked, p.downloadGb)} aria-label={he ? p.title.he : p.title.en} />
            </div>
            <span className="muted small">{he ? p.description.he : p.description.en}</span>
            {p.downloadGb > 0 && <span className="muted small">{L(`מוריד כשמדליקים: כ-${p.downloadGb} GB`, `Downloads when turned on: about ${p.downloadGb} GB`)}</span>}
          </Card>
        ))}
      </div>
      {tools.length > 0 && (
        <>
          <h2>{L("כלים אופציונליים", "Optional tools")}</h2>
          <p className="muted">{L("חלקים קטנים שלא נכללים בהתקנה כדי שהיא תישאר קטנה ומהירה. כל אחד יורד פעם אחת, כשצריך אותו או מכאן.", "Small parts that are not in the installer, so it stays small and fast. Each downloads once, when something needs it or from here.")}</p>
          <div className="dep-list">{tools.map((t) => <DepInstallCard key={t.id} id={t.id} view={t} />)}</div>
        </>
      )}
    </div>
  );
}
