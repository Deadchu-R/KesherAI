/**
 * "Where heavy work runs" (CH-15 device capability profile and laptop guard) as a chat surface: the card after
 * `device_target_status` and the side panel (full screen on a phone, also over remote). The card says where picture
 * work goes and why; the panel lets the user check another kind of job (its own API call, no model turn) and lists
 * each of their computers with its memory, graphics memory and power. The words are in device-target-view.ts.
 */
import { useRef, useState } from "react";
import { api } from "./api";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "./StatusSurfaceShell";
import { loadState } from "./status-surfaces-view";
import { kindText, profileLine, runChoiceOf, TARGET_KINDS, targetSentence, type ProfileView, type TargetKind, type TargetView } from "./device-target-view";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";

interface DeviceRow { id: string; name: string; me: boolean; online: boolean; asleepSince?: string; profile?: ProfileView }

const title = () => L("איפה רצה עבודה כבדה", "Where heavy work runs");
const readTarget = (kind: TargetKind, conversation?: string) => api<TargetView>(`/api/devices/target?kind=${kind}${conversation ? `&conversation=${encodeURIComponent(conversation)}` : ""}`);

/**
 * The card in the message: where picture work goes now, and this computer's line.
 *
 * @param props - `item`: the item the tool made.
 */
export function DeviceTargetCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(() => readTarget("image", item.convId), 0);
  return (
    <StatusCard item={item} icon="⚡" title={title()} state={loadState(data, error, false)} error={error} retry={reload} empty="" {...(data ? { stateWord: data.target === "here" ? L("כאן", "Here") : data.target === "peer" ? L("במחשב אחר", "On another computer") : L("לא תרוץ", "Will not run"), tone: data.target === "none" ? ("warn" as const) : ("good" as const) } : {})}>
      {data && (
        <div className="stack small status-lines device-target-lines">
          <span dir="auto">{targetSentence(data, L)}</span>
          {data.note && <span className="warn" dir="auto" role="status">{data.note}</span>}
          <span className="muted" dir="auto"><bdi>{data.me}</bdi>: {profileLine(data.here, L)}</span>
        </div>
      )}
    </StatusCard>
  );
}

/**
 * The side panel: a job kind picker, the answer for it, and every computer with its profile.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function DeviceTargetPanel({ item, full, onFull }: SurfacePanelProps) {
  const [kind, setKind] = useState<TargetKind>("image");
  // The loader reads the kind from a ref, so a pick reloads at once with the new kind.
  const kindRef = useRef<TargetKind>("image");
  const { data, error, reload } = useLive(() => Promise.all([readTarget(kindRef.current, item.convId), api<{ devices: DeviceRow[] }>("/api/devices")]), 0);
  const state = loadState(data, error, false);
  const pick = (k: TargetKind) => {
    kindRef.current = k;
    setKind(k);
    reload();
  };
  // This chat's computer for heavy work: its own API call (PATCH the chat), no model turn; works over remote too.
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const choose = (runOn: string | null) => {
    if (!item.convId || saving) return;
    setSaving(true);
    setFailed(false);
    api(`/api/conversations/${encodeURIComponent(item.convId)}`, { method: "PATCH", body: JSON.stringify({ runOn }) })
      .then(reload, () => setFailed(true))
      .finally(() => setSaving(false));
  };
  const [t, st] = data ?? [];
  const others = (st?.devices ?? []).filter((d) => !d.me);
  return (
    <StatusPanel icon="⚡" title={title()} full={full} onFull={onFull} className="device-target-panel">
      <p className="small muted" dir="auto">{L("מחשב נייד על סוללה, או מחשב בלי מספיק זיכרון גרפי, לא מריץ עבודה כבדה בעצמו: היא עוברת למחשב החזק.", "A laptop on battery, or a computer short of GPU memory, never runs heavy work itself: it goes to the strong computer.")}</p>
      <div className="row wrap device-target-kinds" role="radiogroup" aria-label={L("סוג עבודה", "Kind of work")}>
        {TARGET_KINDS.map((k) => (
          <button key={k} type="button" role="radio" aria-checked={k === kind} className={k === kind ? "on" : ""} onClick={() => pick(k)}>{kindText(k, L)}</button>
        ))}
      </div>
      {item.convId && (
        <div className="stack small device-target-choice">
          <span className="muted">{L("איפה העבודה הכבדה של הצ'אט הזה רצה", "Where this chat's heavy work runs")}</span>
          <div className="row wrap device-target-kinds" role="radiogroup" aria-label={L("המחשב לעבודה כבדה", "Computer for heavy work")}>
            <button type="button" role="radio" aria-checked={!t?.runOn} className={!t?.runOn ? "on" : ""} disabled={saving} onClick={() => choose(null)}>{L("אוטומטי", "Auto")}</button>
            <button type="button" role="radio" aria-checked={t?.runOn === "here"} className={t?.runOn === "here" ? "on" : ""} disabled={saving} onClick={() => choose("here")}>{L("המחשב הזה", "This computer")}</button>
            {others.map((d) => (
              <button key={d.id} type="button" role="radio" aria-checked={t?.runOn === runChoiceOf(d.id)} className={t?.runOn === runChoiceOf(d.id) ? "on" : ""} disabled={saving} onClick={() => choose(runChoiceOf(d.id))}><bdi>{d.name}</bdi></button>
            ))}
          </div>
          {failed && <span className="warn" role="alert">{L("לא הצלחתי לשמור את הבחירה. נסו שוב.", "Could not save the choice. Try again.")}</span>}
        </div>
      )}
      {t?.note && <p className="device-target-answer warn" dir="auto" role="status">{t.note}</p>}
      {state !== "done" || !t ? <StateNote state={state} empty="" error={error} retry={reload} /> : (
        <>
          <p className={`device-target-answer${t.target === "none" ? " warn" : ""}`} dir="auto" role="status">{targetSentence(t, L)}</p>
          <ul className="device-target-list">
            <li><strong dir="auto"><bdi>{t.me}</bdi> · {L("המחשב הזה", "This computer")}</strong><span className="muted small block" dir="auto">{profileLine(t.here, L)}</span>{t.here.game && <span className="pill warn">{L("משחק פעיל", "Game running")}</span>}</li>
            {others.map((d) => (
              <li key={d.id}>
                <strong dir="auto"><bdi>{d.name}</bdi> · {d.online && !d.asleepSince ? L("מחובר", "Online") : L("לא מחובר", "Offline")}</strong>
                <span className="muted small block" dir="auto">{d.profile ? profileLine(d.profile, L) : L("עוד לא שלח את הנתונים שלו (גרסה ישנה).", "Has not sent its details yet (an older version).")}</span>
                {d.profile?.game && <span className="pill warn">{L("משחק פעיל", "Game running")}</span>}
              </li>
            ))}
          </ul>
          <div className="row wrap"><button type="button" style={{ minHeight: 44 }} onClick={reload}>{L("בדוק שוב", "Check again")}</button></div>
        </>
      )}
    </StatusPanel>
  );
}
