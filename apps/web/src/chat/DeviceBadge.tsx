/**
 * The chat header's device badge (CH-15): a bolt line icon and "Desk-PC" when heavy work (pictures, video, music, 3D, big chat models)
 * leaves this computer because it is a laptop on battery or short of graphics memory, or "No strong PC" when no
 * computer can take it now. Hidden when heavy work runs here, so a single strong PC keeps a clean header. It asks
 * `GET /api/devices/target` (the PC it talks to, also from the phone over remote) every two minutes while shown, and
 * opens the `device-target` surface beside the chat on click (full screen on a phone).
 */
import { useEffect, useState } from "react";
import { api } from "../api";
import { openSurface } from "../ArtifactPanel";
import { getLocale, he$ } from "../i18n";
import { startPolling } from "../poll";
import { Glyph } from "../ui/Glyph";
import { showBadge, targetSentence, targetShort, type TargetView } from "../device-target-view";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The badge.
 *
 * @param props - `convId`: the chat it opens the panel beside.
 */
export function DeviceBadge({ convId }: { convId: string }) {
  const [t, setT] = useState<TargetView | null>(null);
  useEffect(() => {
    const stop = startPolling(() => api<TargetView>("/api/devices/target?kind=image").then(setT, () => undefined), 120_000, { whenHidden: "pause" });
    return stop;
  }, []);
  if (!t || !showBadge(t)) return null;
  const tip = targetSentence(t, L);
  return (
    <Button className={`device-badge${t.target === "none" ? " warn" : ""}`} title={tip} aria-label={tip}
      onClick={() => openSurface({ surface: "device-target", kind: "device-target", id: `device-target-${Date.now()}`, convId, title: L("איפה רצה עבודה כבדה", "Where heavy work runs") })}>
      <span className="device-badge-icon" aria-hidden="true"><Glyph of="⚡" size={14} /></span>
      <bdi className="device-badge-name">{targetShort(t, L)}</bdi>
    </Button>
  );
}
