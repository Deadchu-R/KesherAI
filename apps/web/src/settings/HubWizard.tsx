import { useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { HUB_STEPS, hubCheckText, hubStepState, type HubCheckAnswer, type HubStepState } from "./hub-wizard-view";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

const MARK: Record<HubStepState, { icon: string; label: [string, string] }> = {
  done: { icon: "✓", label: ["בוצע", "Done"] },
  todo: { icon: "○", label: ["חסר", "Missing"] },
  unknown: { icon: "○", label: ["לא נבדק", "Not checked"] },
  manual: { icon: "•", label: ["בדקו בעצמכם", "Check it yourself"] },
};

/** What the wizard draws from. */
export interface HubWizardViewProps {
  /** The address field. */
  address: string;
  /** The last check's answer. */
  check?: HubCheckAnswer | undefined;
  /** This computer is paired with the checked address. */
  paired: boolean;
  /** This computer is paired with some hub: saving another address would drop that pairing, so it is not offered. */
  pairedElsewhere: boolean;
  /** The checked address is already the saved one. */
  saved: boolean;
  busy: boolean;
  onAddress: (v: string) => void;
  onCheck: () => void;
  onSave: (url: string) => void;
}

/**
 * The wizard's steps (no state of its own, so it is drawn in tests).
 *
 * @param p - What to draw.
 */
export function HubWizardView(p: HubWizardViewProps) {
  const base = (p.check && p.check.state === "ok" ? p.check.url : "") || "";
  return (
    <div className="stack hub-wizard-body">
      <label className="cloud-hub-url">
        <span className="small muted">{L("כתובת המרכז החדש", "The new hub's address")}</span>
        <div className="row">
          <input className="grow" type="url" dir="ltr" inputMode="url" autoComplete="off" placeholder="https://kesher-hub.example.workers.dev" value={p.address} disabled={p.busy} onChange={(e) => p.onAddress(e.target.value)} />
        </div>
      </label>
      {p.check && <p className={`small ${p.check.state === "ok" ? "muted" : "bad"}`} role="status">{L(...hubCheckText(p.check))}</p>}
      <ol className="hub-wizard-steps">
        {HUB_STEPS.map((step) => {
          const state = hubStepState(step.id, p.check, p.paired);
          const href = step.id === "pair" ? (base ? `${base}/#pair` : "") : step.link.href;
          return (
            <li key={step.id} className={`stack hub-step ${state}`}>
              <div className="row wrap">
                <span className="hub-step-mark" aria-hidden="true">{MARK[state].icon}</span>
                <b className="grow">{L(...step.title)}</b>
                <span className="small muted">{L(...MARK[state].label)}</span>
              </div>
              <span className="small">{L(...step.text)}</span>
              {step.code && <code className="small" dir="ltr">{step.code}</code>}
              <div className="row wrap">
                {href && <a className="button" href={href} target="_blank" rel="noopener noreferrer">{L(...step.link.label)}</a>}
                {step.id !== "fork" && <Button disabled={p.busy || !p.address.trim()} onClick={p.onCheck}>{L("בדוק", "Check")}</Button>}
                {step.id === "pair" && base && !p.saved && !p.pairedElsewhere && <Button variant="primary" disabled={p.busy} onClick={() => p.onSave(base)}>{L("שמור את הכתובת", "Save this address")}</Button>}
              </div>
              {step.id === "pair" && base && !p.saved && p.pairedElsewhere && <span className="small muted">{L("המחשב כבר מחובר למרכז אחר. קודם לחצו 'נתק מהמרכז'.", "This computer is paired with another hub. Press 'Disconnect from the hub' first.")}</span>}
            </li>
          );
        })}
      </ol>
    </div>
  );
}

/**
 * "Build your own hub": the README's steps, with a check of each against the new hub. It saves only the hub's address.
 *
 * @param url - The saved hub address.
 * @param paired - Whether this computer is paired with it.
 * @param onSave - Saves a checked address (the card's own `PUT /api/hub`).
 */
export function HubWizard({ url, paired, onSave }: { url?: string | undefined; paired: boolean; onSave: (url: string) => void }) {
  const [address, setAddress] = useState(url ?? "");
  const [check, setCheck] = useState<HubCheckAnswer>();
  const [busy, setBusy] = useState(false);
  const run = () => {
    setBusy(true);
    void api<HubCheckAnswer>(`/api/hub/check?url=${encodeURIComponent(address.trim())}`)
      .then(setCheck, () => setCheck({ url: "", state: "unreachable" }))
      .finally(() => setBusy(false));
  };
  const saved = !!check?.url && check.url === url;
  return (
    <details className="hub-wizard">
      <summary>{L("בנו מרכז משלכם (חינם, ב-Cloudflare שלכם)", "Build your own hub (free, on your own Cloudflare)")}</summary>
      <HubWizardView
        address={address}
        check={check}
        paired={paired && saved}
        pairedElsewhere={paired && !saved}
        saved={saved}
        busy={busy}
        onAddress={(v) => {
          setAddress(v);
          setCheck(undefined);
        }}
        onCheck={run}
        onSave={onSave}
      />
    </details>
  );
}
