import { withLists } from "./safe-answer";
import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { Select } from "./ui/Select";
import { Segmented } from "./ui/Segmented";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { Switch } from "./ui/Switch";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const when = (iso: string) => new Date(iso).toLocaleString(getLocale() === "he" ? "he-IL" : undefined, { dateStyle: "short", timeStyle: "short" });

interface Req { at: string; address: string; method: string; path: string; status: number; via: "tunnel" | "network"; device?: string; ms?: number }
interface Dev { id: string; name: string; createdAt: string; lastSeen?: string; lastAddress?: string }

interface Log {
  requests?: Req[];
  visitors: Array<{ address: string; first: string; last: string; count: number; via: "tunnel" | "network"; agent?: string }>;
  refused: Array<{ at: string; address: string; method: string; path: string; status: number; via: "tunnel" | "network"; device?: string; kind?: "device-key" | "shared" | "other" | "none" }>;
}

/** Settings → Phone: who came in from outside, and who was refused. */
export function AccessLogSection() {
  const [log, setLog] = useState<Log | null>(null);
  const [filter, setFilter] = useState<"all" | "refused" | "tunnel">("all");
  const load = () => void api<unknown>("/api/access-log").then((r) => setLog(withLists<Log>(r, ["visitors", "refused"], ["requests"]) ?? null), () => undefined);
  useEffect(load, []);
  if (!log) return null;
  const why = (s: number) => (s === 401 ? L("טוקן שגוי או חסר", "wrong or missing token") : s === 403 ? L("אתר אחר / לא מורשה", "another website / not allowed") : L("יותר מדי ניסיונות", "too many tries"));
  const keyOf = (k: "device-key" | "shared" | "other" | "none") => (k === "none" ? L("ללא טוקן", "no token") : k === "other" ? L("מפתח שונה / לא ידוע", "different or unknown key") : k === "device-key" ? L("מפתח מכשיר", "device key") : L("טוקן גישה מרחוק", "remote access token"));
  const via = (v: "tunnel" | "network") => (v === "tunnel" ? L("דרך האינטרנט", "through the internet") : L("ברשת הביתית", "on your network"));
  return (
    <Card as="section" variant="card" className="stack access-log">
      <div className="row">
        <h2 className="grow">{L("מי נכנס מבחוץ", "Who came in from outside")}</h2>
        <Button type="button" onClick={load}>{L("רענן", "Refresh")}</Button>
        <Button type="button" onClick={() => void api("/api/access-log", { method: "DELETE" }).then(load, (e: Error) => toast(e.message))}>{L("נקה", "Clear")}</Button>
      </div>
      <p className="muted small">{L("כל מכשיר שהתחבר ל-KesherAI שלא מהמחשב הזה, וכל ניסיון שנחסם. לא נשמרים טוקנים או תוכן. על 5 ניסיונות שנחסמו תוך 10 דקות תקבל התראה.", "Every device that reached KesherAI from somewhere other than this computer, and every refused try. No tokens or contents are kept. Five refusals in 10 minutes send you an alert.")}</p>
      <h3>{L("נכנסו", "Got in")}</h3>
      {log.visitors.length ? (
        <ul className="al-list">
          {log.visitors.map((v) => (
            <li key={v.address}><b dir="ltr">{v.address}</b> <span className="muted">· {via(v.via)} · {L(`${v.count} פעמים`, `${v.count} times`)} · {L("אחרון:", "last:")} {when(v.last)}{v.agent ? ` · ${v.agent}` : ""}</span></li>
          ))}
        </ul>
      ) : <p className="muted">{L("אף אחד עדיין.", "Nobody yet.")}</p>}
      <h3>{L("נחסמו", "Refused")}</h3>
      {log.refused.length ? (
        <ul className="al-list bad-list">
          {log.refused.slice(0, 50).map((r, i) => (
            <li key={r.at + i}><b dir="ltr">{r.device ?? r.address}</b> <span className="muted">· {when(r.at)} · {via(r.via)} · {r.device && r.status === 403 ? L("המכשיר שלך: הגדרה שזמינה רק במחשב עצמו", "your device: a setting only the computer itself may change") : why(r.status)}{r.kind ? ` · ${keyOf(r.kind)}` : ""} · <span dir="ltr">{r.method} {r.path}</span></span></li>
          ))}
        </ul>
      ) : <p className="muted">{L("לא היו ניסיונות שנחסמו.", "No refused tries.")}</p>}

      <details className="al-requests">
        <summary>{L(`יומן בקשות מלא (${log.requests?.length ?? 0})`, `Full request log (${log.requests?.length ?? 0})`)}</summary>
        <Segmented aria-label={L("איזה בקשות", "Which requests")} value={filter} onChange={setFilter}
          options={[{ id: "all", label: L("הכל", "All") }, { id: "refused", label: L("נחסמו", "Refused") }, { id: "tunnel", label: L("דרך האינטרנט", "Through the internet") }]} />
        <div className="al-table" role="table">
          {(log.requests ?? []).filter((r) => filter === "all" || (filter === "refused" ? r.status >= 400 : r.via === "tunnel")).slice(0, 300).map((r, i) => (
            <div key={r.at + i} role="row" className={r.status >= 400 ? "bad" : ""}>
              <span>{when(r.at)}</span>
              <b dir="ltr">{r.device ?? r.address}</b>
              <span dir="ltr">{r.method} {r.path}</span>
              <span dir="ltr">{r.status}{r.ms !== undefined ? ` · ${r.ms} ms` : ""}</span>
              <span className="muted">{via(r.via)}</span>
            </div>
          ))}
        </div>
      </details>
    </Card>
  );
}

/**
 * Settings → Phone: each paired device has a key of its own (removable
 * alone), and how strictly the internet link lets devices in.
 */
export function DeviceKeysSection() {
  const [d, setD] = useState<{ devices: Dev[]; blocked?: Array<{ name: string; at: string }>; devicesOnly: boolean; idleDays: number } | null>(null);
  // The device whose "Revoke link" waits for the second tap, and the one being revoked.
  const [asking, setAsking] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);
  const load = () => void api<unknown>("/api/remote/devices").then((r) => setD(withLists<NonNullable<typeof d>>(r, ["devices"]) ?? null), () => undefined);
  useEffect(load, []);
  if (!d) return null;
  const revoke = (x: Dev) => {
    setRevoking(x.id);
    void api(`/api/remote/devices/${x.id}/revoke`, { method: "POST" })
      .then(() => {
        toast(L(`${x.name} נותק ונחסם`, `${x.name} was disconnected and blocked`));
        // The pairing QR code above shows the shared token, which just changed (PhoneSection).
        window.dispatchEvent(new Event("kesher:shared-token"));
      }, (e: Error) => toast(e.message))
      .finally(() => (setRevoking(null), setAsking(null), load()));
  };
  const put = (body: Record<string, unknown>) => void api<unknown>("/api/remote/devices", { method: "PUT", body }).then((r) => setD((old) => withLists<NonNullable<typeof d>>(r, ["devices"]) ?? old), (e: Error) => toast(e.message));
  return (
    <Card as="section" variant="card" className="stack">
      <h2>{L("מכשירים מחוברים והגנה על הגישה מכל מקום", "Paired devices, and protecting access from anywhere")}</h2>
      <p className="muted small">{L("כל מכשיר שמתחבר מקבל מפתח משלו. אפשר לנתק מכשיר אחד בלי לגעת בשאר, והיומן מראה איזה מכשיר נכנס.", "Each device that pairs gets a key of its own: one can be removed without touching the others, and the log shows which device came in.")}</p>
      {d.devices.length ? (
        <ul className="al-list">
          {d.devices.map((x) => (
            <li key={x.id} className="stack device-key-row">
              <div className="row wrap">
                <span className="grow"><b>{x.name}</b> <span className="muted">· {L("חובר", "paired")} {when(x.createdAt)}{x.lastSeen ? ` · ${L("נראה לאחרונה", "last seen")} ${when(x.lastSeen)}` : ""}{x.lastAddress ? <> · <bdi dir="ltr">{x.lastAddress}</bdi></> : ""}</span></span>
                {asking !== x.id && <Button type="button" className="danger" onClick={() => setAsking(x.id)} aria-label={L(`נתק וחסום את ${x.name}`, `Revoke ${x.name}'s link`)}>{L("נתק וחסום", "Revoke link")}</Button>}
              </div>
              {asking === x.id && (
                <div className="device-revoke-confirm stack" role="alert">
                  <span className="small">{L(`${x.name} יתנתק מיד: המפתח שלו מפסיק לעבוד והחיבורים הפתוחים שלו נסגרים. כדי לחזור הוא יצטרך לבקש חיבור מחדש ואתה תאשר במחשב. גם הטוקן המשותף וקוד ה-QR מתחלפים: מכשיר שמתחבר איתם (בלי מפתח משלו) יצטרך לסרוק שוב.`, `${x.name} is disconnected at once: its key stops working and its open connections close. To come back it must pair again, and you approve it on the computer. The shared token and the QR code change too: a device that connects with them (without a key of its own) must scan again.`)}</span>
                  <div className="row wrap">
                    <Button type="button" className="danger" disabled={revoking === x.id} onClick={() => revoke(x)} aria-label={L(`אישור: נתק וחסום את ${x.name}`, `Confirm: revoke ${x.name}'s link`)}>{revoking === x.id ? L("מנתק…", "Revoking…") : L("נתק וחסום", "Revoke link")}</Button>
                    <Button type="button" disabled={revoking === x.id} onClick={() => setAsking(null)}>{L("ביטול", "Cancel")}</Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : <p className="muted small">{L("עוד אין מכשירים עם מפתח משלהם. מכשיר שמתחבר מעכשיו (חיבור ברשת הביתית) יקבל אחד.", "No devices with their own key yet; a device that pairs from now on (on the home network) gets one.")}</p>}
      {!!d.blocked?.length && <p className="muted small">{L("חסומים (יחזרו רק אם תאשר חיבור מחדש במחשב):", "Blocked (they come back only if you approve a new pairing on the computer):")} {d.blocked.slice(-5).map((b) => b.name).join(", ")}</p>}
      <Switch checked={d.devicesOnly} onChange={(on) => put({ devicesOnly: on })} label={L("דרך האינטרנט: רק מכשירים מחוברים עם מפתח משלהם (מומלץ). הטוקן המשותף והקוד QR יעבדו רק ברשת הביתית.", "Through the internet: only paired devices with their own key (recommended). The shared token and the QR code then work only on the home network.")} />
      <label className="row small">{L("מכשיר שלא היה בשימוש", "A device not used for")}
        <Select value={d.idleDays} onChange={(e) => put({ idleDays: Number(e.target.value) })}>
          {[0, 7, 14, 30, 60, 90].map((n) => <option key={n} value={n}>{n === 0 ? L("אף פעם", "never") : L(`${n} ימים`, `${n} days`)}</option>)}
        </Select>
        {L("לא ייכנס דרך האינטרנט עד שישתמשו בו ברשת הביתית.", "cannot come in through the internet until it is used on the home network.")}
      </label>
    </Card>
  );
}
