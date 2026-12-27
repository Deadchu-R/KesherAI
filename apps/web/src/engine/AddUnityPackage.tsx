import { useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { desktop } from "../library";
import { ConvertWithAI, unsupportedOf, type Unsupported } from "./ConvertWithAI";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** "Add to a project…" (this computer): copies the package into the project's Packages folder. */
export function AddUnityPackage({ compact = false, project }: { compact?: boolean; /** The project shown: its package can be updated in one click. */ project?: string }) {
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  // A Unity older than the package supports (2021.3): "Convert with AI" is offered.
  const [unsupported, setUnsupported] = useState<(Unsupported & { project?: string }) | null>(null);
  const bridge = desktop();
  if (!bridge) return null;
  const pick = async (given?: string) => {
    setError("");
    setMsg("");
    setUnsupported(null);
    const folder = given ?? (await bridge.pickFolder());
    if (!folder) return;
    try {
      setMsg((await api<{ message: string }>("/api/unity/install", { method: "POST", body: { project: folder } })).message);
      dispatchEvent(new Event("kesher-unity-added"));
    } catch (e) {
      setError((e as Error).message);
      const u = unsupportedOf(e);
      if (u) setUnsupported({ ...u, project: folder.split(/[\\/]/).pop() });
    }
  };
  return (
    <div className="stack ue-install">
      <div className="row">
        {project && <Button onClick={() => void pick(project)} title={L("מעתיק את הגרסה החדשה של חבילת KesherAI לפרויקט הזה", "Copies the newest KesherAI package into this project")}>⟳ {L(`עדכן את החבילה ב-${project.split(/[\\/]/).pop()}`, `Update the package in ${project.split(/[\\/]/).pop()}`)}</Button>}
        <Button variant={compact ? "normal" : "primary"} onClick={() => void pick()}>📁 {L("הוסף לפרויקט…", "Add to a project…")}</Button>
        {!compact && <span className="muted small">{L("בחר את תיקיית הפרויקט (זו שיש בה Assets ו-Packages).", "Pick the project folder (the one with Assets and Packages).")}</span>}
      </div>
      {msg && <p className="pill good">✅ {msg}</p>}
      {error && <p className="error">{error}</p>}
      {unsupported && <ConvertWithAI {...unsupported} />}
    </div>
  );
}
