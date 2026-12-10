/**
 * Chat surface for the live scene view (stage 1 of research r-20261128-05): exposes the existing SceneLive pane as a
 * standalone chat surface so it can be opened directly in the chat (card + side panel) without navigating to the
 * Scenes panel. The engine is carried in the item's `data` field as a JSON-encoded SceneEngine; the conversation id
 * comes from the item's `convId`. On the phone (and over remote) the card shows a static placeholder with an "Open"
 * button, since the live stream costs battery and data there by default.
 */
import type { SceneEngine } from "@kesher/shared";
import { getLocale, he$ } from "./i18n";
import { SceneLive } from "./SceneLive";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** Parses the engine from the item's data payload; falls back to "unity" when missing or invalid. */
export function parseSceneLiveEngine(data?: string): SceneEngine {
  if (!data) return "unity";
  try {
    const v = JSON.parse(data);
    if (v === "unity" || v === "unreal" || v === "godot") return v as SceneEngine;
  } catch { /* ignore */ }
  return "unity";
}

/** A small preview card in the message: engine name + "live view" label. Heavy streaming lives only in the panel. */
export function SceneLiveCard({ item }: SurfaceCardProps) {
  const engine = parseSceneLiveEngine(item.data);
  const name = engine === "unity" ? "Unity" : engine === "unreal" ? "Unreal" : "Godot";
  return (
    <div className="scene-live-card" dir="auto">
      <b>{L("תצוגה חיה", "Live view")}</b>
      <span className="muted small">{name}</span>
    </div>
  );
}

/** The side panel (or full-screen on the phone): reuses the existing SceneLive pane with the current conversation. */
export function SceneLivePanel({ item }: SurfacePanelProps) {
  const conv = item.convId ?? "";
  const engine = parseSceneLiveEngine(item.data);
  if (!conv) {
    return <div className="scene-live-empty muted small" dir="auto">{L("אין שיחה פעילה", "No active conversation")}</div>;
  }
  return <SceneLive conv={conv} engine={engine} />;
}