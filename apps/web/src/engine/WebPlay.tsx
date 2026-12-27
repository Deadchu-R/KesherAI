import { useCallback, useEffect, useState } from "react";
import { api, isRemote } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { openInBrowser } from "../open-in-browser";
import { startPolling } from "../poll";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What /api/games/web-builds says about a project. */
interface WebStatus {
  /** The default build folder has an index.html. */
  ready: boolean;
  /** KesherAI can make a web build for this project (Unity; Godot with a "Web" preset). */
  canBuild: boolean;
  /** Why it cannot (Unreal has no web export; Godot has no preset), in both languages. */
  note?: { he: string; en: string };
  job?: { state: "running" | "done" | "failed"; log?: string };
}

/**
 * The web build buttons of a game project card (RESEARCH_LOG "Play a web build on the phone"): "Build for web" (Unity,
 * Godot), and "Play on the phone", which opens the served build full screen with a small back/reload overlay: in the
 * app's browser pane on the computer, in the whole window on the phone and in remote (a threaded build needs the page
 * to be its own top-level page). Unreal shows why there is nothing to build.
 *
 * @param project - The project's folder and engine.
 */
export function WebPlay({ project }: { project: { engine: string; path: string } }) {
  const [st, setSt] = useState<WebStatus | null>(null);
  const q = `/api/games/web-builds?projectId=${encodeURIComponent(project.path)}`;
  const load = useCallback(() => void api<WebStatus>(q).then(setSt, () => setSt(null)), [q]);
  const running = st?.job?.state === "running";
  useEffect(() => {
    load();
    // Quicker while a build runs (a Unity web build takes minutes).
    if (!running) return;
    const t = startPolling(load, 4000, { whenHidden: "pause", skipFirst: true });
    return t;
  }, [load, running]);

  const build = () =>
    void api("/api/games/web-builds/build", { method: "POST", body: { projectId: project.path } }).then(() => {
      toast(L("בונה גרסת ווב…", "Building for web…"));
      setTimeout(load, 500);
    }, (e: Error) => toast(e.message));
  const play = () =>
    void api<{ url: string }>("/api/games/web-builds", { method: "POST", body: { projectId: project.path, lang: getLocale() === "he" ? "he" : "en" } }).then(async (r) => {
      // r.url is a full address on the game origin (its own port), never KesherAI's own: a game cannot reach the app.
      if (!isRemote() && (await openInBrowser(r.url, { private: true }))) return;
      location.assign(r.url);
    }, (e: Error) => toast(e.message));

  if (!st) return null;
  return (
    <>
      {st.ready && <Button variant="primary" disabled={running} onClick={play}>▶ {L("שחק בטלפון", "Play on the phone")}</Button>}
      {st.canBuild && <Button disabled={running} onClick={build}>{running ? L("בונה ווב…", "Building web…") : L("בנה לווב", "Build for web")}</Button>}
      {st.job?.state === "failed" && <p className="small games-problem" role="alert">{L("בניית הווב נכשלה", "The web build failed")}{st.job.log ? `: ${st.job.log}` : ""}</p>}
      {!st.canBuild && st.note && <p className="muted small games-sub">{L(st.note.he, st.note.en)}</p>}
    </>
  );
}
