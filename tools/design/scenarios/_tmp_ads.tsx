import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { approvalDeviceHeaders, setApprovalDeviceToken } from "../chat/NumberMatch";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One paired device as `GET /api/approval-devices` lists it. */
interface PairedDevice {
  id: string;
  label: string;
  pairedAt: number;
  expiresAt: number;
  usedAt?: number;
  /** The device this page is open on. */
  current: boolean;
}

interface DevicesView {
  days: number;
  codeForIrreversible: boolean;
  devices: PairedDevice[];
}

const day = (ms: number) => new Date(ms).toLocaleDateString(getLocale() === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "short", year: "numeric" });

/**
 * Settings → Phone: devices paired for approvals (core approval-devices.ts). A device picks the computer's number once,
 * then approves risky asks with one tap until its pairing ends. Lists each device and when it ends, with Remove (any
 * device may remove one); how many days a pairing lasts and "still ask the number for steps that cannot be undone" are
 * changed on this computer only.
 */
export function ApprovalDevicesSection() {
  const [view, setView] = useState<DevicesView | null>(null);
  const [err, setErr] = useState("");
  const load = () => void api<DevicesView>("/api/approval-devices", { headers: approvalDeviceHeaders(), cache: "no-store" }).then(setView, () => undefined);
  useEffect(load, []);
  if (!view) return null;
  const save = (body: { days?: number; codeForIrreversible?: boolean }) =>
    void api("/api/approval-devices", { method: "PUT", body }).then(() => { setErr(""); load(); }, (e: Error) => setErr(e.message));
  const remove = (d: PairedDevice) =>
    void api(`/api/approval-devices/${encodeURIComponent(d.id)}`, { method: "DELETE" }).then(() => {
      if (d.current) setApprovalDeviceToken(undefined);
      load();
    }, (e: Error) => setErr(e.message));
  return (
    <div className="approval-devices">
      <h3>{L("מכשירים מקושרים לאישורים", "Devices paired for approvals")}</h3>
      <p className="muted small" dir="auto" style={{ overflowWrap: "anywhere" }}>
        {L(
          "מכשיר שבחר פעם אחת את המספר שמוצג במחשב מאשר אחר כך בלחיצה אחת, עד שהקישור נגמר. מכשיר לא מקושר או שהקישור שלו נגמר יתבקש לבחור את המספר שוב.",
          "A device that picked the number shown on the computer once then approves with one tap until its pairing ends. An unpaired or ended device picks the number again.",
        )}
      </p>
      {view.devices.length === 0 ? (
        <p className="muted small">{L("אין מכשירים מקושרים.", "No paired devices.")}</p>
      ) : (
        <ul style={{ listStyle: "none", padding: 0, margin: 0 }}>
          {view.devices.map((d) => (
            <li key={d.id} className="row" style={{ gap: 8, flexWrap: "wrap", alignItems: "center" }}>
              <span className="grow" dir="auto" style={{ overflowWrap: "anywhere" }}>
                <b dir="ltr">{d.label}</b>
                {d.current ? L(" · המכשיר הזה", " · this device") : ""}
                <br />
                <span className="muted small">{L(`קושר ${day(d.pairedAt)} · פג ב-${day(d.expiresAt)}`, `Paired ${day(d.pairedAt)} · ends ${day(d.expiresAt)}`)}</span>
              </span>
              <button type="button" onClick={() => remove(d)}>{L("הסרה", "Remove")}</button>
            </li>
          ))}
        </ul>
      )}
      <label className="row small" style={{ gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        {L("קישור נמשך (ימים)", "A pairing lasts (days)")}
        <input type="number" min={1} max={365} defaultValue={view.days} style={{ width: 80 }} onBlur={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 1 && n <= 365 && n !== view.days) save({ days: n }); }} />
      </label>
      <label className="check">
        <input type="checkbox" checked={view.codeForIrreversible} onChange={(e) => save({ codeForIrreversible: e.target.checked })} />
        {L("לבקש את המספר גם ממכשיר מקושר לפעולות שאי אפשר לבטל (מחיקה, תשלום, שליחה החוצה)", "Still ask the number on a paired device for steps that can't be undone (delete, payment, sending out)")}
      </label>
      {err && <p className="error small" role="alert" dir="auto">{err}</p>}
    </div>
  );
}
