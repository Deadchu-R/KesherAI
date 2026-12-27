/**
 * The guard's banner and its poller, apart from the settings section so the first paint does not load that section
 * (and the schedule editor inside it).
 */
import { useEffect, useState } from "react";
import { api } from "./api";
import { startPolling } from "./poll";
import { getLocale, t, he$ } from "./i18n";
import type { Standby } from "./standby";
import type { GuardConfig, Reading } from "./GuardSection";
import { Button } from "./ui/Button.js";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

export interface GuardStatus {
  config: GuardConfig;
  cards: Reading[];
  paused: boolean;
  cooling: boolean;
  system?: { ramUsed: number; ramTotal: number; cpu: number; cpuTemp?: number };
  systemHold?: string;
  systemHoldHe?: string;
  waiting: number;
  running: number;
  lastUnload?: { what: string; at: string };
  standby?: Standby;
}

/**
 * Polls the guard while mounted.
 *
 * @param ms - How often.
 * @returns The latest status (null until the first answer) and a setter.
 */
export function useGuard(ms: number): [GuardStatus | null, (g: GuardStatus) => void] {
  const [g, setG] = useState<GuardStatus | null>(null);
  useEffect(() => {
    let alive = true;
    // Keeps reading while the window is hidden or in the tray (every 15 s then), so a guard alert never waits (poll.ts).
    const stop = startPolling(() => api<GuardStatus>("/api/guard").then((x) => alive && setG(x), () => undefined), ms, { hiddenMs: 15_000 });
    return () => {
      alive = false;
      stop();
    };
  }, [ms]);
  return [g, setG];
}

/** A bar across the app while local work is held (paused, or a card is cooling), with Resume. */
export function GuardBanner() {
  const [g, setG] = useGuard(8000);
  if (!g || !g.config.enabled || (!g.paused && !g.cooling && !g.systemHold)) return null;
  // The slot lets the start screen show the line over its empty top margin instead of being pushed down (styles.css).
  return (
    <div className="guard-slot">
      <p className="guard-banner row">
        <span className="grow">{g.cooling ? `🌡 ${t("guardCooling", { temp: g.config.resumeTemp })}` : g.systemHold ? `⏳ ${L("עבודה חדשה ממתינה", "New work waits")}: ${L(g.systemHoldHe ?? g.systemHold, g.systemHold)}` : `⏸ ${t("guardPausedNote")}`}{g.waiting ? ` · ${t("guardWaiting", { n: g.waiting })}` : ""}</span>
        {g.paused && <Button variant="primary" type="button" onClick={() => void api<GuardStatus>("/api/guard/pause", { method: "POST", body: { on: false } }).then(setG)}>▶ {t("guardResume")}</Button>}
      </p>
    </div>
  );
}
