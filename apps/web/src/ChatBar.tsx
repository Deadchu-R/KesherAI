import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";
import { BarPopover } from "./ui/BarPopover";
import { Button } from "./ui/Button";
import { Card } from "./ui/Look";
import { Glyph } from "./ui/Glyph";
import { Switch } from "./ui/Switch";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * The buttons a chat's bar can show, and which show when nothing was chosen (found by a user: too many
 * buttons in a chat). Settings → Chats sets the default for every chat; a chat's ⚙ changes its own.
 */
export const BAR_BUTTONS: Array<{ key: string; he: string; en: string; on: (kind: string) => boolean }> = [
  { key: "steps", he: "שלבים", en: "Steps", on: () => true },
  { key: "browser", he: "דפדפן", en: "Browser", on: () => true },
  { key: "files", he: "קבצים", en: "Files", on: () => true },
  { key: "workspace", he: "סביבת עבודה (קוד)", en: "Workspace (code)", on: (kind) => kind === "code" },
  { key: "team", he: "צוות מודלים", en: "Model team", on: () => false },
  { key: "group", he: "קבוצת פרסונות", en: "Persona group", on: () => false },
  { key: "coach", he: "מאמן", en: "Coach", on: () => false },
  { key: "context", he: "הקשר", en: "Context", on: () => false },
  { key: "blueprint", he: "Blueprint (כשמחובר Unreal)", en: "Blueprint (with Unreal connected)", on: () => true },
  { key: "plugins", he: "חלוניות של תוספים", en: "Plugin panes", on: () => true },
];

let defaults: Record<string, boolean> | null = null;
const listeners = new Set<(d: Record<string, boolean>) => void>();

/** Settings' default for every chat's bar (read once, shared). */
export function useBarDefaults(): Record<string, boolean> {
  const [d, setD] = useState<Record<string, boolean>>(defaults ?? {});
  useEffect(() => {
    listeners.add(setD);
    if (!defaults) void api<Record<string, boolean>>("/api/chat-bar").then((x) => ((defaults = x), listeners.forEach((l) => l(x))), () => undefined);
    return () => void listeners.delete(setD);
  }, []);
  return d;
}

/** Saves Settings' default for every chat. */
export function saveBarDefaults(next: Record<string, boolean>): Promise<void> {
  return api<Record<string, boolean>>("/api/chat-bar", { method: "PUT", body: next }).then((x) => {
    defaults = x;
    listeners.forEach((l) => l(x));
  });
}

/**
 * Whether a chat's bar shows a button: the chat's own choice, else Settings' default, else the built-in one.
 *
 * @param key - The button.
 * @param kind - The chat's kind ("chat", "code").
 */
export function barShows(key: string, kind: string, chat: Record<string, boolean> | undefined, global: Record<string, boolean>): boolean {
  return chat?.[key] ?? global[key] ?? BAR_BUTTONS.find((b) => b.key === key)?.on(kind) ?? true;
}

/** This chat's ⚙: switch the buttons its bar shows; "for every chat" makes it Settings' default. */
export function ChatBarButton(props: ChatBarProps) {
  return (
    <BarPopover icon={<span aria-hidden="true"><Glyph of="⚙" /></span>} label={L("הגדרות הצ'אט", "Chat settings")} title={L("אילו כפתורים יופיעו בצ'אט הזה", "Which buttons this chat shows")} className="chat-bar-btn">
      {() => <ChatBarForm {...props} />}
    </BarPopover>
  );
}

interface ChatBarProps {
  kind: string;
  bar: Record<string, boolean> | undefined;
  onChange: (bar: Record<string, boolean> | null) => void;
}

/** The ⚙ panel's content: one switch per button, then "for every chat" and "like the default". */
export function ChatBarForm({ kind, bar, onChange }: ChatBarProps) {
  const global = useBarDefaults();
  return (
    <div className="stack chat-bar-form" role="group" aria-label={L("כפתורים בצ'אט הזה", "Buttons in this chat")}>
      <strong>{L("כפתורים בצ'אט הזה", "Buttons in this chat")}</strong>
      {BAR_BUTTONS.map((b) => (
        <Switch key={b.key} label={L(b.he, b.en)} checked={barShows(b.key, kind, bar, global)} defaultChecked={barShows(b.key, kind, undefined, global)} onChange={(v) => onChange({ ...(bar ?? {}), [b.key]: v })} />
      ))}
      <div className="row wrap">
        <Button type="button" className="small" onClick={() => void saveBarDefaults(Object.fromEntries(BAR_BUTTONS.map((b) => [b.key, barShows(b.key, kind, bar, global)]))).then(() => { onChange(null); toast(L("זו ברירת המחדל לכל הצ'אטים עכשיו.", "This is now the default for every chat.")); }, (e: Error) => toast(e.message))}>{L("לכל הצ'אטים", "For every chat")}</Button>
        {bar && <Button type="button" className="small" onClick={() => onChange(null)}>{L("כמו ברירת המחדל", "Like the default")}</Button>}
      </div>
      <span className="muted small">{L("ברירת המחדל: הגדרות ← צ'אטים. חלונית פתוחה נשארת עם הכפתור שלה.", "The default: Settings → Chats. An open pane keeps its button.")}</span>
    </div>
  );
}

/** Settings → Chats: the buttons every chat's bar shows (each chat can change its own with its ⚙). */
export function ChatBarSection() {
  const global = useBarDefaults();
  return (
    <Card as="section" variant="card" className="stack">
      <h2>{L("כפתורים בצ'אט", "Buttons in a chat")}</h2>
      <p className="muted">{L("מה יופיע בסרגל של כל צ'אט. בכל צ'אט אפשר לשנות לעצמו דרך ⚙.", "What every chat's bar shows. Each chat can change its own with ⚙.")}</p>
      {BAR_BUTTONS.map((b) => (
        <Switch key={b.key} label={L(b.he, b.en)} checked={global[b.key] ?? b.on("chat")} {...(b.key === "workspace" ? {} : { defaultChecked: b.on("chat") })} onChange={(v) => void saveBarDefaults({ ...global, [b.key]: v }).catch((err: Error) => toast(err.message))} />
      ))}
    </Card>
  );
}
