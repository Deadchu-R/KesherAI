import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { Button } from "./ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The server's answer (GET /api/privacy/code-folder). */
interface CodeFolderState {
  everywhere: boolean;
  answer: boolean | null;
}

/**
 * Asked where a code folder is chosen: may its code go to services that train on it? Until answered, the server sends
 * them nothing. Hidden on an install that allows it everywhere.
 */
export function CodeTrainingQuestion({ folder }: { folder: string }) {
  const [state, setState] = useState<CodeFolderState>();
  const path = folder.trim();
  useEffect(() => {
    setState(undefined);
    if (!path) return;
    let alive = true;
    // Typing a path: ask the server once the typing stops.
    const timer = setTimeout(() => void api<CodeFolderState>(`/api/privacy/code-folder?folder=${encodeURIComponent(path)}`).then((r) => alive && setState(r), () => undefined), 300);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [path]);
  if (!path || !state || (state.everywhere && state.answer === null)) return null;
  const put = (allow: boolean) => void api<CodeFolderState>("/api/privacy/code-folder", { method: "PUT", body: { folder: path, allow } }).then(setState, (e: Error) => toast(e.message));
  if (state.answer !== null) {
    return (
      <p className="row wrap small">
        <span className="grow">{state.answer ? L("קוד מהתיקייה הזו יכול להישלח לשירותים שמתאמנים עליו.", "This folder's code may go to services that train on it.") : L("קוד מהתיקייה הזו לא נשלח לשירותים שמתאמנים עליו.", "This folder's code is not sent to services that train on it.")}</span>
        <Button type="button" onClick={() => put(!state.answer)}>{L("שינוי", "Change")}</Button>
      </p>
    );
  }
  return (
    <div className="row wrap small" role="group">
      <span className="grow">{L("לאפשר לשלוח את הקוד של התיקייה הזו לשירותים שעשויים להתאמן עליו (למשל שכבות חינמיות)? בלי תשובה לא נשלח אליהם דבר.", "May this folder's code go to services that may train on it (such as free tiers)? Without an answer nothing is sent to them.")}</span>
      <Button type="button" onClick={() => put(false)}>{L("לא לשלוח", "Don't send")}</Button>
      <Button type="button" onClick={() => put(true)}>{L("לאפשר", "Allow")}</Button>
    </div>
  );
}
