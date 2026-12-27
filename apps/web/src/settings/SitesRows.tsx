import { useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { removeSitePath, SITES_PATH, type SitesInfo } from "./sites-view";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Long site names break inside their row instead of leaving it (390 px phone). */
const WRAP = { overflowWrap: "anywhere" as const, minWidth: 0 };

/**
 * The allowed sites with Remove, and adding a site by hand (on the computer only; the server refuses it elsewhere).
 * Shared by Settings › Browser and computer › Sites and its chat surface: every change is its own call to
 * `/api/browser/sites` (no model turn), so it works the same on the phone and in remote.
 *
 * @param p.info - The list now.
 * @param p.apply - Takes the list the server sends back after a change.
 */
export function AllowedSitesRows(p: { info: SitesInfo; apply: (info: SitesInfo) => void }) {
  const [host, setHost] = useState("");
  const [level, setLevel] = useState<"open" | "act">("act");
  const [error, setError] = useState("");
  const day = (iso: string) => new Date(iso).toLocaleDateString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "short", year: "numeric" });
  const add = () => {
    setError("");
    void api<SitesInfo>(SITES_PATH, { method: "POST", body: { site: host, level } }).then(
      (r) => {
        p.apply(r);
        setHost("");
      },
      (e: Error) => setError(e.message),
    );
  };
  const remove = (site: string) => {
    setError("");
    void api<SitesInfo>(removeSitePath(site), { method: "DELETE" }).then(p.apply, (e: Error) => setError(e.message));
  };
  return (
    <div className="stack" style={{ minWidth: 0 }}>
      {p.info.entries.length ? (
        <ul className="plain-list">
          {p.info.entries.map((e) => (
            <li key={e.site} className="row" style={{ minWidth: 0 }}>
              <span className="grow" style={WRAP}>
                <code dir="ltr" style={WRAP}>{e.site}</code>
                <span className="muted small" dir="auto"> · {e.level === "open" ? L("פתיחה וקריאה בלבד", "Open and read only") : L("פתיחה, לחיצה והקלדה", "Open, click and type")}{e.at ? ` · ${L("מאז", "since")} ${day(e.at)}` : ""}</span>
              </span>
              <Button type="button" aria-label={`${L("הסר", "Remove")} ${e.site}`} onClick={() => remove(e.site)}>{L("הסר", "Remove")}</Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted small" dir="auto">{L("עוד אין. אישורים לצ'אט או לשעה נמצאים בהגדרות › אישורים.", "None yet. Approvals for a chat or 1 hour are in Settings › Approvals.")}</p>
      )}
      {p.info.canAdd ? (
        <div className="stack">
          <div className="row" style={{ flexWrap: "wrap", minWidth: 0 }}>
            <input dir="ltr" className="grow" style={{ minWidth: "min(12rem, 100%)" }} value={host} placeholder="example.com  /  *.example.com" aria-label={L("אתר", "Site")} onChange={(e) => setHost(e.target.value)} onKeyDown={(e) => e.key === "Enter" && host.trim() && add()} />
            <Select className="ksel-field" value={level} style={{ maxWidth: "100%" }} aria-label={L("מה מותר", "What is allowed")} onChange={(e) => setLevel(e.target.value as "open" | "act")}>
              <option value="act">{L("פתיחה, לחיצה והקלדה", "Open, click and type")}</option>
              <option value="open">{L("פתיחה וקריאה בלבד", "Open and read only")}</option>
            </Select>
            <Button type="button" disabled={!host.trim()} onClick={add}>{L("הוסף אתר", "Add site")}</Button>
          </div>
          <p className="muted small" dir="auto">{L("שם האתר בלבד, בלי כתובת או נתיב. \"*.\" בהתחלה כולל גם תת-אתרים.", "Only the site's name, no address or path. A leading \"*.\" also covers its subdomains.")}</p>
        </div>
      ) : (
        <p className="muted small" dir="auto">{L("הוספת אתר ידנית אפשרית רק במחשב עצמו; מכאן אפשר לצפות ולהסיר.", "Adding a site by hand is possible only on the computer; here you can view and remove.")}</p>
      )}
      {error && <p className="small" role="alert" dir="auto" style={WRAP}>{error}</p>}
    </div>
  );
}

/**
 * The blocked sites (never opened), read-only: they are changed in Settings › Browser and computer safety.
 *
 * @param p.blocked - The blocked sites.
 */
export function BlockedSitesRow(p: { blocked: string[] }) {
  return p.blocked.length ? (
    <p className="small" style={WRAP}><span dir="auto">{L("חסומים (אף פעם לא נפתחים):", "Blocked (never opened):")}</span> <span className="muted" dir="ltr">{p.blocked.join(", ")}</span></p>
  ) : (
    <p className="muted small" dir="auto">{L("אין אתרים חסומים.", "No blocked sites.")}</p>
  );
}
