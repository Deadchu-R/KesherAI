import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";
import { modelsBackLine, showModelsBack, type ModelsBack } from "../models-back";

/** Where the chat keeps the time of the line the user closed (one line per game, for every chat). */
const CLOSED_KEY = "kesher.modelsBackClosed";

/**
 * A short status line in the chat after the full game mode: "the game closed, the models are back". It asks
 * /api/light-profile when the chat opens and when the window comes back to the front (no polling), so it works the same
 * on the phone over remote. Closing it hides that one line in every chat; the next game brings a new one.
 */
export function ModelsBackLine() {
  const [back, setBack] = useState<ModelsBack | undefined>();
  const [closedAt, setClosedAt] = useState<number | undefined>(() => Number(localStorage.getItem(CLOSED_KEY)) || undefined);
  useEffect(() => {
    let alive = true;
    const look = () => void api<{ back?: ModelsBack }>("/api/light-profile").then((s) => alive && setBack(s.back), () => undefined);
    look();
    const onFront = () => document.visibilityState === "visible" && look();
    document.addEventListener("visibilitychange", onFront);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onFront);
    };
  }, []);
  if (!showModelsBack(back, closedAt)) return null;
  const he = getLocale() === "he";
  const close = () => {
    localStorage.setItem(CLOSED_KEY, String(back.at));
    setClosedAt(back.at);
  };
  return (
    <div className="models-back-line" role="status">
      <span className="grow" dir="auto">{modelsBackLine(back, he)}</span>
      <button type="button" className="chip-text" aria-label={he ? "סגור" : "Close"} onClick={close}>×</button>
    </div>
  );
}
