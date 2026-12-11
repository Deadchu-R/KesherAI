import { useState } from "react";
import { getLocale, he$ } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Variants of Vidu S3 (research #84): Avatar, Editing live edits, Game playable worlds. */
const VARIANTS = [
  { id: "avatar", he: "אווטאר", en: "Avatar" },
  { id: "editing", he: "עריכה חיה", en: "Editing" },
  { id: "game", he: "משחק מקוד", en: "Game" },
] as const;

/**
 * Settings › Models → Video → Vidu S3 optional model card (FUTURE_FEATURES line 81): open-weight real-time video
 * family from ShengShu. Closed by default, never while a game runs; hosted API switch for machines that cannot run
 * it locally. The card fits 390 px mobile and 1280 px desktop RTL with >=44 px touch targets and no horizontal
 * scroll; model names and paths are wrapped in <bdi dir="ltr">, numbers use tabular-nums.
 */
export function ViduS3Card() {
  const [on, setOn] = useState(false);
  const [variant, setVariant] = useState<typeof VARIANTS[number]["id"]>("avatar");
  const [apiMode, setApiMode] = useState(false);

  return (
    <section className="card stack vidu-s3-card">
      <div className="row wrap">
        <h2 className="grow">🎬 {L("Vidu S3 — מודל וידאו אופציונלי", "Vidu S3 — Optional video model")}</h2>
        <label className="row small">
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />
          {on ? L("פועל", "On") : L("כבוי", "Off")}
        </label>
      </div>
      <p className="muted small">
        {L(
          "מודל וידאו בזמן אמת בקוד פתוח מ-ShengShu: אווטאר, עריכה חיה של מצלמה או וידאו, ומשחקים שנוצרים מקוד. סגור כברירת מחדל, לא פועל בזמן משחק.",
          "Open-weight real-time video family from ShengShu: avatar, live editing of a camera or video, and playable worlds from code. Closed by default, never while a game runs."
        )}
      </p>
      <label className="stack small">
        <span>{L("גרסה", "Variant")}</span>
        <select
          dir="ltr"
          value={variant}
          disabled={!on}
          onChange={(e) => setVariant(e.target.value as typeof variant)}
          aria-label={L("גרסת Vidu S3", "Vidu S3 variant")}
        >
          {VARIANTS.map((v) => (
            <option key={v.id} value={v.id}>
              <bdi dir="ltr">{v.en}</bdi> · {L(v.he, v.en)}
            </option>
          ))}
        </select>
      </label>
      <label className="row small">
        <input type="checkbox" checked={apiMode} disabled={!on} onChange={(e) => setApiMode(e.target.checked)} />
        <span className="grow">
          {L(
            "השתמש ב-Vidu Stream API (למחשבים שלא יכולים להריץ מקומית)",
            "Use Vidu Stream API (for computers that cannot run it locally)"
          )}
        </span>
      </label>
      <div className="vidu-s3-meta muted small">
        <span>{L("משקל:", "Weights:")}&nbsp;<bdi dir="ltr" className="tabular">~12 GB</bdi></span>
        <span>{L("VRAM:", "VRAM:")}&nbsp;<bdi dir="ltr" className="tabular">≥16 GB</bdi></span>
        <span>{L("רישיון:", "License:")}&nbsp;<bdi dir="ltr">Community (geo-fenced)</bdi></span>
      </div>
    </section>
  );
}