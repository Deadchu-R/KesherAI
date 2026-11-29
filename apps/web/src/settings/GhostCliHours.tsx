import { formatBandRanges, type InboxState } from "@kesher/shared";
import { getLocale, he$ } from "../i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** A band's label: "00–03" … "21–24". */
const bandLabel = (i: number) => `${String(i * 3).padStart(2, "0")}–${String(i * 3 + 3).padStart(2, "0")}`;

/** A time of day on this device ("12:00"). */
const clock = (ms: number) => new Date(ms).toLocaleTimeString(getLocale() === "he" ? "he-IL" : "en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });

/**
 * Settings → Task inbox → GhostCLI hours (Roee, 29.11): when GhostCLI runs tasks. One line with the allowed hours (learned
 * from how it did in each 3-hour band, or the manual list) and what it does now, a switch for "only at its good
 * hours", and 8 toggles to pick the hours by hand (none picked = the learned ones). Reads `ghostcli.hours` of
 * `GET /api/task-inbox` and writes through the settings, so it works the same on the phone in remote.
 *
 * @param p - The inbox's state and the settings writer.
 */
export function GhostCliHours({ s, put }: { s: InboxState; put: (body: Record<string, unknown>) => void }) {
  const h = s.ghostcli?.hours;
  if (!h) return null;
  const set = (v: Record<string, unknown>) => put({ ghostcli: v });
  const source = { manual: L("ידני", "manual"), learned: L("נלמד", "learned"), all: L("כל היום", "all day") }[h.source];
  const ranges = h.enabled ? formatBandRanges(h.allowed) : formatBandRanges(h.allowed.map(() => true));
  const toggle = (i: number) => {
    const next = h.allowed.map((a, k) => (k === i ? !a : a));
    set({ hours: next.flatMap((a, k) => (a ? [k] : [])) });
  };
  return (
    <div className="stack tinbox-gcli-hours">
      <p className="small" dir="auto">
        {L("שעות פעילות: ", "Runs at: ")}
        <bdi dir="ltr">{ranges}</bdi> ({source}) · {L("עכשיו: ", "now: ")}
        {h.waitingUntil ? <>{L("ממתין עד ", "waiting until ")}<bdi dir="ltr">{clock(h.waitingUntil)}</bdi></> : L("פעיל", "running")}
      </p>
      <label className="row wrap small">
        <input type="checkbox" checked={h.enabled} onChange={(e) => set({ goodHoursOnly: e.target.checked })} />
        <span className="grow">{L("רק בשעות הטובות", "Only at its good hours")}</span>
      </label>
      {h.enabled && (
        <>
          <span className="small muted">{L("עריכת שעות (ריק = הנלמדות)", "Edit hours (none = the learned ones)")}</span>
          <div className="row wrap">
            {h.allowed.map((on, i) => (
              <button key={i} type="button" className={on ? "chip-text on" : "chip-text"} aria-pressed={on} onClick={() => toggle(i)}>
                <bdi dir="ltr">{bandLabel(i)}</bdi>
              </button>
            ))}
            {h.manual.length > 0 && <button type="button" className="chip-text" onClick={() => set({ hours: [] })}>{L("חזרה לנלמד", "Back to learned")}</button>}
          </div>
        </>
      )}
    </div>
  );
}
