import { useState } from "react";
import { t } from "./i18n";
import type { SurfacePanelProps, SurfaceCardProps } from "./surfaces";

type StudioState = "idle" | "building" | "learning" | "review";

interface FeedItem { id: string; text: string; time: string; }

const MOCK_FEED: FeedItem[] = [
  { id: "1", text: "Unity editor connected", time: "2m" },
  { id: "2", text: "PlayerController.cs compiled", time: "5m" },
  { id: "3", text: "Enemy.prefab imported", time: "8m" },
];

export function GameStudioCard({ item }: SurfaceCardProps) {
  const state = (item.data as StudioState) || "idle";
  const key = ("studioState" + state.charAt(0).toUpperCase() + state.slice(1)) as any;
  return (
    <div className="game-studio-card" dir="rtl">
      <div className="game-studio-card__state">{t(key)}</div>
      <div className="game-studio-card__title">{item.title || t("studioTitle")}</div>
    </div>
  );
}

export function GameStudioPanel({ item, full }: SurfacePanelProps) {
  const [state, setState] = useState<StudioState>((item.data as StudioState) || "idle");
  const [feed] = useState<FeedItem[]>(MOCK_FEED);
  const states: StudioState[] = ["idle", "building", "learning", "review"];
  return (
    <div className={`game-studio-panel ${full ? "game-studio-panel--full" : ""}`} dir="rtl">
      <header className="game-studio-panel__header">
        <h2 className="game-studio-panel__title">{item.title || t("studioTitle")}</h2>
        <div className="game-studio-panel__states">
          {states.map((s) => {
            const k = ("studioState" + s.charAt(0).toUpperCase() + s.slice(1)) as any;
            return (
              <button key={s} type="button"
                className={`game-studio-state-btn ${state === s ? "game-studio-state-btn--active" : ""}`}
                onClick={() => setState(s)} aria-pressed={state === s}>
                {t(k)}
              </button>
            );
          })}
        </div>
      </header>
      <div className="game-studio-panel__body">
        <section className="game-studio-visual" aria-label={t("studioVisualLabel")}>
          <div className="game-studio-visual__placeholder">
            {state === "building" && <span className="game-studio-visual__spinner" aria-hidden="true" />}
            <p>{t("studioVisualPlaceholder")}</p>
          </div>
        </section>
        <aside className="game-studio-feed" aria-label={t("studioFeedLabel")}>
          <h3 className="game-studio-feed__title">{t("studioFeedTitle")}</h3>
          <ul className="game-studio-feed__list">
            {feed.map((e) => (
              <li key={e.id} className="game-studio-feed__item">
                <span className="game-studio-feed__text">{e.text}</span>
                <time className="game-studio-feed__time">{e.time}</time>
              </li>
            ))}
          </ul>
        </aside>
      </div>
    </div>
  );
}
