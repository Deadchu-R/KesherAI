/**
 * "My Tailscale network" (28.11 scan, item c): the user's own tailnet name, so only its `*.ts.net` machines count as
 * their own network (a model there is a "server", not the cloud, for Auto's "local only" and the privacy rules); any
 * other `*.ts.net` address, such as someone's public Funnel, stays the cloud. One form, shown in Settings › Privacy,
 * on the phone (same page over remote) and in the chat (`own_network_status` → the `own-network` surface). It saves
 * through `PUT /api/own-network` (no model turn); the field checks the name with the server's own `parseTailnet`.
 */
import { useState } from "react";
import { parseTailnet } from "@kesher/shared";
import { api } from "../api";
import { toast } from "../library";
import { L, StateNote, StatusCard, StatusPanel, useLive } from "../StatusSurfaceShell";
import { loadState } from "../status-surfaces-view";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

interface OwnNetwork { tailnet: string }

const read = () => api<OwnNetwork>("/api/own-network");

/** The title, the same everywhere. */
const title = () => L("רשת ה-Tailscale שלי", "My Tailscale network");

/** The one-line explanation under the title. */
const explain = () => L("רק מחשבים ברשת הזו (‎*.ts.net‎) נחשבים שלך; כל כתובת ts.net אחרת נחשבת ענן.", "Only machines in this network (*.ts.net) count as yours; any other ts.net address counts as the cloud.");

/** What is saved, as a line. */
const savedLine = (t: string) => (t ? <span dir="auto">{L("הרשת שלי", "My network")}: <bdi dir="ltr" className="mono">{t}</bdi></span> : <span dir="auto">{L("לא הוגדרה: אף כתובת ts.net לא נחשבת שלך.", "Not set: no ts.net address counts as yours.")}</span>);

/**
 * The field with its live check and Save (shared by the Settings section and the chat panel).
 *
 * @param props - `saved`: the tailnet as saved ("" for none); `onSaved`: called with the new value.
 */
export function OwnNetworkForm({ saved, onSaved }: { saved: string; onSaved: (t: string) => void }) {
  const [draft, setDraft] = useState(saved);
  const [busy, setBusy] = useState(false);
  const parsed = parseTailnet(draft);
  const save = () => {
    if (parsed === null || parsed === saved) return;
    setBusy(true);
    void api<OwnNetwork>("/api/own-network", { method: "PUT", body: { tailnet: parsed } }).then((x) => { setDraft(x.tailnet); onSaved(x.tailnet); toast(L("נשמר.", "Saved.")); }, (e: Error) => toast(e.message)).finally(() => setBusy(false));
  };
  return (
    <div className="stack small own-network-form">
      <label className="stack small">
        <span>{L("שם הרשת (למשל tail1234 או tail1234.ts.net)", "Network name (e.g. tail1234 or tail1234.ts.net)")}</span>
        <input type="text" dir="ltr" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} maxLength={300} style={{ minHeight: 44, maxWidth: "100%" }}
          value={draft} placeholder="tail1234.ts.net" aria-invalid={parsed === null}
          onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === "Enter" && save()} />
      </label>
      {parsed === null
        ? <span className="small" role="alert" dir="auto" style={{ color: "var(--danger, #c0392b)" }}>{L("זה לא שם של רשת Tailscale. אותיות, ספרות ומקפים, כמו tail1234.", "That is not a Tailscale network name. Letters, digits and hyphens, like tail1234.")}</span>
        : parsed && parsed !== draft.trim().toLowerCase() && <span className="small muted" dir="auto">{L("יישמר כ", "Will be saved as")} <bdi dir="ltr" className="mono">{parsed}</bdi></span>}
      <div className="row wrap">
        <Button type="button" style={{ minHeight: 44 }} disabled={busy || parsed === null || parsed === saved} onClick={save}>{parsed === "" && saved ? L("נקה", "Clear") : L("שמור", "Save")}</Button>
      </div>
    </div>
  );
}

/** Settings › Privacy: the section (the phone shows the same page over remote). */
export function OwnNetworkSection() {
  const { data, reload } = useLive(read, 0);
  if (!data) return null;
  return (
    <Card as="section" variant="card" className="stack" id="own-network">
      <h2>🔒 {title()}</h2>
      <p className="muted small">{explain()}</p>
      <OwnNetworkForm key={data.tailnet} saved={data.tailnet} onSaved={reload} />
    </Card>
  );
}

/**
 * The chat's card: what is saved.
 *
 * @param props - `item`: the item the tool made.
 */
export function OwnNetworkCard({ item }: SurfaceCardProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusCard item={item} icon="🔒" title={title()} state={state} error={error} retry={reload} empty="" {...(data ? { stateWord: data.tailnet ? L("מוגדרת", "Set") : L("לא מוגדרת", "Not set"), tone: data.tailnet ? ("good" as const) : ("muted" as const) } : {})}>
      {data && <div className="stack small status-lines">{savedLine(data.tailnet)}</div>}
    </StatusCard>
  );
}

/**
 * The side panel: the explanation and the form.
 *
 * @param props - `full` / `onFull`: full screen.
 */
export function OwnNetworkPanel({ full, onFull }: SurfacePanelProps) {
  const { data, error, reload } = useLive(read, 0);
  const state = loadState(data, error, false);
  return (
    <StatusPanel icon="🔒" title={title()} full={full} onFull={onFull} className="own-network-panel">
      {state !== "done" || !data ? <StateNote state={state} empty="" error={error} retry={reload} /> : (
        <>
          <p className="small muted" dir="auto">{explain()}</p>
          <div className="small">{savedLine(data.tailnet)}</div>
          <OwnNetworkForm key={data.tailnet} saved={data.tailnet} onSaved={reload} />
        </>
      )}
    </StatusPanel>
  );
}
