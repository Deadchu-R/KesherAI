import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { Segmented } from "../ui/Segmented";
import { categoryStyle } from "../category-hue";
import { groupByKind, promptKind, PROMPT_KINDS, type PromptKind } from "../editable-groups";
import { refreshPrompts, usePrompts, type SavedPrompt } from "../SlashMenu";
import { useRowWindow } from "../list-window";
import { ShowMoreRows } from "../ShowMoreRows";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
type Draft = Omit<SavedPrompt, "id"> & { id?: string };
const HE_TITLES: Record<string, string> = { summarize: "סיכום", translate: "תרגום (עברית ⇄ אנגלית)", fix: "תיקון באג", explain: "הסבר פשוט", email: "כתיבת מייל", review: "סקירת קוד" };

const KIND_NAME: Record<PromptKind, [string, string]> = { form: ["עם טופס", "With a form"], input: ["עם טקסט אחרי הפקודה", "Takes your text"], fixed: ["טקסט קבוע", "Fixed text"] };

/** The prompt library: prompts run with `/command` in any message box. */
export function PromptsPage() {
  const prompts = usePrompts().filter((p) => !p.plugin);
  const [templates, setTemplates] = useState<Draft[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [kind, setKind] = useState<PromptKind | "all">("all");
  const light = document.documentElement.dataset.light === "1";
  useEffect(() => {
    void api<{ templates: Draft[] }>("/api/prompts").then((r) => setTemplates(r.templates), () => undefined);
  }, []);
  const save = async (d: Draft) => {
    try {
      await api("/api/prompts", { method: "POST", body: d });
      setDraft(null);
      await refreshPrompts();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async (p: SavedPrompt) => {
    await api(`/api/prompts/${p.id}`, { method: "DELETE" }).catch((e: Error) => toast(e.message));
    await refreshPrompts();
  };
  const have = new Set(prompts.map((p) => p.command));
  const filtered = kind === "all" ? prompts : prompts.filter((p) => promptKind(p) === kind);
  const win = useRowWindow(filtered, { step: 40, resetKey: kind, keep: (p) => draft?.id === p.id });
  const title = (tp: Draft) => (getLocale() === "he" ? HE_TITLES[tp.command] ?? tp.title : tp.title);
  return (
    <div className="page prompts">
      <div className="page-head">
        <h1>{L("פרומפטים", "Prompts")}</h1>
        <p className="muted">{L("פרומפטים שמורים שמפעילים בהקלדת / בכל תיבת הודעה. {{input}} בפרומפט מוחלף במה שכותבים אחרי הפקודה, למשל: /translate בוקר טוב", "Saved prompts you run by typing / in any message box. {{input}} in a prompt is replaced by what you write after the command, e.g. /translate good morning")}</p>
        <p className="muted small">{L('שדות: {{שם}} או {{טון | select:options=["רשמי","קליל"]:default="רשמי":required}} פותחים טופס קטן למילוי לפני שהפרומפט נכנס לתיבה. סוגים: text, textarea, select, number, checkbox, date (אותו תחביר כמו ב-Open WebUI).', 'Fields: {{name}} or {{tone | select:options=["formal","casual"]:default="formal":required}} open a small form to fill before the prompt goes into the box. Types: text, textarea, select, number, checkbox, date (the same syntax as Open WebUI).')}</p>
      </div>
      {draft ? (
        <Card as="form" variant="card" className="kb-form" onSubmit={(e) => { e.preventDefault(); void save(draft); }}>
          <div className="row">
            <label>{L("פקודה", "Command")}<input dir="ltr" value={`/${draft.command}`} onChange={(e) => setDraft({ ...draft, command: e.target.value.replace(/^\/+/, "") })} autoFocus /></label>
            <label className="grow">{L("כותרת", "Title")}<input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
          </div>
          <label>{L("הפרומפט", "The prompt")}<textarea rows={7} dir="auto" value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} placeholder={"…\n\n{{input}}"} /></label>
          <div className="row">
            <Button variant="primary" type="submit" disabled={!draft.command.trim() || !draft.text.trim()}>{L("שמור", "Save")}</Button>
            <Button type="button" onClick={() => setDraft(null)}>{L("ביטול", "Cancel")}</Button>
          </div>
        </Card>
      ) : (
        <div className="row"><Button variant="primary" type="button" onClick={() => setDraft({ command: "", title: "", text: "" })}>{L("+ פרומפט חדש", "+ New prompt")}</Button></div>
      )}
      {prompts.length > 1 && (
        <Segmented aria-label={L("סינון פרומפטים", "Filter prompts")} value={kind} onChange={setKind} options={[
          { id: "all", label: L("הכול", "All") },
          ...PROMPT_KINDS.map((k) => ({ id: k, label: L(...KIND_NAME[k]) })),
        ]} />
      )}
      {groupByKind(win.rows, PROMPT_KINDS, promptKind, kind).map((g) => (
        <section key={g.kind} className="stack list-group cat-coded" style={categoryStyle(g.kind, light)}>
          <h2>{L(...KIND_NAME[g.kind])}</h2>
          {g.items.map((p) => (
            <Card as="section" variant="card" key={p.id} className="persona-card">
              <div className="row">
                <strong className="slash-cmd" dir="ltr">/{p.command}</strong>
                <span className="muted small" dir="auto">{p.title}</span>
                <span className="grow" />
                <Button type="button" onClick={() => setDraft(p)}>{L("עריכה", "Edit")}</Button>
                <Button type="button" onClick={() => void remove(p)}>{L("מחיקה", "Delete")}</Button>
              </div>
              <p className="muted small persona-text" dir="auto">{p.text.length > 240 ? `${p.text.slice(0, 240)}…` : p.text}</p>
            </Card>
          ))}
        </section>
      ))}
      <ShowMoreRows hidden={win.hidden} onMore={win.more} />
      {!draft && templates.some((tp) => !have.has(tp.command)) && (
        <Card as="section" variant="card">
          <h3>{L("להוסיף בלחיצה", "Add with one click")}</h3>
          <div className="persona-templates">
            {templates.filter((tp) => !have.has(tp.command)).map((tp) => (
              <button key={tp.command} type="button" onClick={() => void save({ ...tp, title: title(tp) })}>
                {title(tp)} <span className="slash-cmd muted" dir="ltr">/{tp.command}</span>
              </button>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
