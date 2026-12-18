import { useEffect, useState } from "react";
import type { StartupMode, StartupPart } from "@kesher/shared";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { Segmented } from "../ui/Segmented";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What `GET /api/startup` answers (core/routes/startup.ts). */
interface Row extends StartupPart {
  mode: StartupMode;
}

/** Each mode's name on the switch. */
const MODE_NAME: Record<StartupMode, [string, string]> = { boot: ["בהדלקה", "At start-up"], "first-use": ["בשימוש הראשון", "On first use"], off: ["כבוי", "Off"] };
const MODES: StartupMode[] = ["boot", "first-use", "off"];

/** "≈1.2 GB" / "≈250 MB". */
const ram = (mb: number) => (mb >= 1024 ? `≈${(mb / 1024).toFixed(1)} GB` : `≈${mb} MB`);

/**
 * Settings › Computer and graphics card › What starts at start-up (`#/settings/computer/startup`, Roee 18.12): every
 * part of KesherAI with what it does, about how much RAM it holds while it runs, and a three-way switch (at start-up /
 * on first use / off). The core is locked, with why. A change takes effect at the next start. Works from the phone too.
 */
export function StartupSection() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<{ parts: Row[] }>("/api/startup").then((r) => setRows(r.parts), () => setRows([]));
  }, []);
  const choose = (id: string, mode: StartupMode) => {
    setBusy(true);
    void api<{ parts: Row[] }>("/api/startup", { method: "PUT", body: { id, mode } })
      .then((r) => {
        setRows(r.parts);
        toast(L("נשמר. ישפיע בהדלקה הבאה של קשר.", "Saved. It takes effect the next time KesherAI starts."));
      }, (e: Error) => toast(e.message))
      .finally(() => setBusy(false));
  };
  return (
    <section className="card stack startup-section" id="startup">
      <h2>{L("מה עולה בהדלקה", "What starts at start-up")}</h2>
      <p className="muted small">{L("מה קשר מדליק כשהוא עולה. \"בשימוש הראשון\" חוסך זיכרון: הרכיב עולה רק כשצריך אותו. שינוי משפיע בהדלקה הבאה.", "What KesherAI starts when it starts. \"On first use\" saves memory: the part starts only when it is needed. A change takes effect at the next start.")}</p>
      {rows === null && <p className="muted small" aria-busy="true">{L("טוען…", "Loading…")}</p>}
      {rows?.map((p) => (
        <div key={p.id} className="row" style={{ flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <span className="grow" style={{ minWidth: 180, overflowWrap: "anywhere" }}>
            <b dir="auto">{L(p.he, p.en)}</b> <span className="pill small"><bdi dir="ltr">{ram(p.ramMb)}</bdi></span>
            <br />
            <span className="muted small" dir="auto">{L(p.whatHe, p.whatEn)}</span>
            {p.lockedEn && (
              <>
                <br />
                <span className="muted small" dir="auto">🔒 {L(p.lockedHe ?? "", p.lockedEn)}</span>
              </>
            )}
          </span>
          <Segmented<StartupMode>
            aria-label={L(`מתי ${p.he} עולה`, `When ${p.en} starts`)}
            value={p.mode}
            onChange={(m) => choose(p.id, m)}
            options={MODES.map((m) => ({
              id: m,
              label: L(MODE_NAME[m][0], MODE_NAME[m][1]),
              disabled: busy || !!p.lockedEn || !p.modes.includes(m),
              title: p.modes.includes(m) ? undefined : L("לא זמין לרכיב הזה", "Not offered for this part"),
            }))}
          />
        </div>
      ))}
    </section>
  );
}
