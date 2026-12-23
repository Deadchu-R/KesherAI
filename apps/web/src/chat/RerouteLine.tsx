import { useState } from "react";
import type { RerouteReason } from "@kesher/shared";
import { getLocale, he$ } from "../i18n";
import { rerouteWhy } from "./reroute-line";
import "./reroute-line.page.css";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The one-tap reroute line (core reroute-offer.ts): the local model is busy, out of memory or off, and a free cloud
 * helper is ready. "Answer through the free cloud" stops the slow turn and answers the last message again through the
 * pool, for this turn only; nothing is sent before the tap. Works the same on a 390 px phone (the buttons take the row).
 *
 * @param props.reason - What happened.
 * @param props.onReroute - The tap: calls the reroute route; resolves with an error text, or nothing when it worked.
 * @param props.onStop - Stops the turn (the chat's own stop), when it still runs.
 */
export function RerouteLine({ reason, onReroute, onStop }: { reason: RerouteReason; onReroute: () => Promise<string | undefined>; onStop?: () => void }) {
  const he = getLocale() === "he";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  return (
    <div className="reroute-line" role="status">
      <span className="reroute-text" dir="auto">☁️ {rerouteWhy(reason, he)} — {L("לענות דרך הענן החינמי?", "answer through the free cloud?")}</span>
      <span className="reroute-actions">
        <button
          type="button"
          className="primary"
          dir="auto"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            setError("");
            void onReroute().then((err) => {
              if (err) setError(err);
              setBusy(false);
            });
          }}
        >
          {busy ? L("עובר…", "Switching…") : L("ענה דרך הענן", "Answer via cloud")}
        </button>
        {onStop && <button type="button" dir="auto" onClick={onStop}>{L("עצור", "Stop")}</button>}
      </span>
      {error && <span className="reroute-error" dir="auto">{error}</span>}
    </div>
  );
}
