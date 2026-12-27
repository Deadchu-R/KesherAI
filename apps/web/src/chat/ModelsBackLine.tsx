import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale } from "../i18n";
import { gameNowLine, modelsBackLine, showModelsBack, whyGameLine, type GameNow, type ModelsBack, type WhyGame } from "../models-back";
import { IconButton } from "../ui/IconButton";

/** Where the chat keeps the time of the line the user closed (one line per game, for every chat). */
const CLOSED_KEY = "kesher.modelsBackClosed";

/**
 * A short status line in the chat during and after the full game mode: "a game is running: local models are paused"
 * while it runs (only when local work stops), then "the game closed, the models are back". It asks
 * /api/light-profile when the chat opens and when the window comes back to the front (no polling), so it works the same
 * on the phone over remote. Closing it hides that one line in every chat; the next game brings a new one.
 */
export function ModelsBackLine() {
  const [back, setBack] = useState<ModelsBack | undefined>();
  const [game, setGame] = useState<GameNow | undefined>();
  const [why, setWhy] = useState<WhyGame[]>([]);
  const [closedAt, setClosedAt] = useState<number | undefined>(() => Number(localStorage.getItem(CLOSED_KEY)) || undefined);
  useEffect(() => {
    let alive = true;
    const look = () => void api<{ back?: ModelsBack; game?: GameNow; why?: WhyGame[] }>("/api/light-profile").then((s) => {
      if (!alive) return;
      setBack(s.back);
      setWhy(s.why ?? []);
      setGame(s.game?.active && s.game.blocksLocal ? s.game : undefined);
    }, () => undefined);
    look();
    const onFront = () => document.visibilityState === "visible" && look();
    document.addEventListener("visibilitychange", onFront);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onFront);
    };
  }, []);
  const he = getLocale() === "he";
  if (game && game.since !== closedAt) {
    const closeGame = () => {
      localStorage.setItem(CLOSED_KEY, String(game.since));
      setClosedAt(game.since);
    };
    return (
      <div className="models-back-line" role="status">
        <span className="grow" dir="auto">{gameNowLine(game, he)}{whyGameLine(why, he) && <span className="muted"> · <bdi>{whyGameLine(why, he)}</bdi></span>}</span>
        <IconButton className="chip-text" aria-label={he ? "סגור" : "Close"} onClick={closeGame}>×</IconButton>
      </div>
    );
  }
  if (!showModelsBack(back, closedAt)) return null;
  const close = () => {
    localStorage.setItem(CLOSED_KEY, String(back.at));
    setClosedAt(back.at);
  };
  return (
    <div className="models-back-line" role="status">
      <span className="grow" dir="auto">{modelsBackLine(back, he)}</span>
      <IconButton className="chip-text" aria-label={he ? "סגור" : "Close"} onClick={close}>×</IconButton>
    </div>
  );
}
