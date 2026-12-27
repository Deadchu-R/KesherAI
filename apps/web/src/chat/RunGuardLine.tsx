import type { RunGuardReason } from "@kesher/shared";
import { getLocale, he$ } from "../i18n";
import { guardHint, guardWhy } from "./run-guard-line";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The run guard's line under the live turn (core chat-run-guard.ts): "the agent may be stuck", with "Hint" (puts a
 * suggested message into the composer, for the user to send or edit) and "Stop" (the chat's own stop). The turn goes
 * on until the user chooses; nothing is sent by itself.
 *
 * @param props.reason - What the guard saw.
 * @param props.onHint - Puts the hint text into the composer.
 * @param props.onStop - Stops the turn.
 */
export function RunGuardLine({ reason, onHint, onStop }: { reason: RunGuardReason; onHint: (text: string) => void; onStop: () => void }) {
  const he = getLocale() === "he";
  return (
    <div className="run-guard-line" role="status">
      <span className="run-guard-text" dir="auto">🧭 {guardWhy(reason, he)} — {L("אולי הוא תקוע", "it may be stuck")}</span>
      <span className="run-guard-actions">
        <Button dir="auto" onClick={() => onHint(guardHint(reason, he))}>{L("רמז", "Hint")}</Button>
        <Button dir="auto" onClick={onStop}>{L("עצור", "Stop")}</Button>
      </span>
    </div>
  );
}
