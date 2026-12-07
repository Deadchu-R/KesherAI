import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import type { EditorHandle, EditorProps } from "./editor-types";
import NextEditSheet from "./NextEditSheet";
import { applyNextEdit, type NextEdit } from "./next-edit";
import { chooseIde, chosenIde, ides, openInChosenIde, type IdeInfo } from "./ide-look";

export type { CodeProblem } from "./editor-types";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
// The engines: VS Code's (Monaco) with a mouse and keyboard, CodeMirror on touch screens (Monaco does not work with on-screen keyboards).
const MonacoEditor = lazy(() => import("./MonacoEditor"));
const TouchEditor = lazy(() => import("./TouchEditor"));
const touch = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches && !matchMedia("(pointer: fine)").matches;

/**
 * THE code editor of KesherAI: every place that edits code uses it (the IDE
 * panel, Unity scripts, Unreal C++, Blueprint code), so an improvement here
 * reaches all of them. A toolbar that always shows (also on a phone):
 * suggestions, ✨ complete the line with the model chosen for code
 * suggestions, Tab, undo and redo.
 */
export default function CodeEditor(p: EditorProps) {
  const ref = useRef<EditorHandle>(null);
  const [onTouch] = useState(touch);
  const [completing, setCompleting] = useState(false);
  // The model's suggested next edit (a bottom sheet on a phone), with the text it was made for, and its "Why" answer.
  const [nextEdit, setNextEdit] = useState<{ edit: NextEdit; doc: string } | null>(null);
  const [why, setWhy] = useState<{ text: string; loading: boolean } | null>(null);
  const [asking, setAsking] = useState(false);
  const Engine = onTouch ? TouchEditor : MonacoEditor;
  // The person's own code editors (VS Code, Cursor, Rider…): their look here, and opening this file in one.
  const [editors, setEditors] = useState<IdeInfo[]>([]);
  const [lookOf, setLookOf] = useState(chosenIde);
  useEffect(() => {
    let live = true;
    void ides().then((l) => live && setEditors(l));
    return () => {
      live = false;
    };
  }, []);
  const openThere = async () => {
    try {
      await openInChosenIde(p.fullPath!, ref.current?.line() ?? 1);
    } catch (e) {
      toast((e as Error).message);
    }
  };
  // Outline and go-to-definition: move to the line once the engine (loaded lazily) and the file are there.
  useEffect(() => {
    if (!p.jump) return;
    let tries = 0;
    const go = () => {
      if (ref.current) ref.current.goTo(p.jump!.line);
      else if (tries++ < 20) t = setTimeout(go, 100);
    };
    let t = setTimeout(go, 0);
    return () => clearTimeout(t);
  }, [p.jump?.n, p.jump?.line, p.path]);
  /** The word at the cursor (letters, digits, _ and ::), for go-to-definition. */
  const wordAtCursor = () => {
    const { prefix, suffix } = ref.current?.around() ?? { prefix: "", suffix: "" };
    return `${/[\w:]*$/.exec(prefix)?.[0] ?? ""}${/^\w*/.exec(suffix)?.[0] ?? ""}`.replace(/^:+|:+$/g, "");
  };
  const target = editors.find((x) => x.id === lookOf) ?? editors[0];
  const complete = async () => {
    const h = ref.current;
    if (!h || completing) return;
    setCompleting(true);
    try {
      const { prefix, suffix } = h.around();
      const r = await api<{ text: string; off?: boolean }>("/api/code/complete", { method: "POST", body: { prefix, suffix, language: p.language ?? "", path: p.path } });
      if (r.off) toast(L("בחרו מודל להצעות קוד בהגדרות ← מודלים פעילים ← \"הצעות קוד תוך כדי כתיבה\".", "Choose a model for code suggestions in Settings → Active models → \"Code suggestions while typing\"."));
      else if (r.text) h.insert(r.text);
      else toast(L("למודל אין המשך להציע כאן.", "The model has nothing to add here."));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setCompleting(false);
    }
  };
  /** Asks the model for the next edit after the one just made; shows it as a card to apply or dismiss. */
  const askNextEdit = async () => {
    const h = ref.current;
    if (!h || asking) return;
    setAsking(true);
    // A new suggestion clears the old one and its "Why" answer.
    setNextEdit(null);
    setWhy(null);
    try {
      const doc = p.value;
      const r = await api<{ edit: NextEdit | null; off?: boolean }>("/api/code/next-edit", { method: "POST", body: { text: doc, line: h.line(), language: p.language ?? "", path: p.path } });
      if (r.off) toast(L("בחרו מודל להצעות קוד בהגדרות ← מודלים פעילים ← \"הצעות קוד תוך כדי כתיבה\".", "Choose a model for code suggestions in Settings → Active models → \"Code suggestions while typing\"."));
      else if (r.edit) {
        setNextEdit({ edit: r.edit, doc });
        h.goTo(r.edit.startLine);
      } else toast(L("אין עריכה נוספת להציע כאן.", "No further edit to suggest here."));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setAsking(false);
    }
  };
  /** Applies the card's edit when the file is still the one it was made for; otherwise says so. */
  const applyNext = () => {
    const n = nextEdit;
    setNextEdit(null);
    setWhy(null);
    if (!n) return;
    const out = n.doc === p.value ? applyNextEdit(p.value, n.edit) : null;
    if (out === null) toast(L("הקובץ השתנה מאז ההצעה. בקשו עריכה חדשה.", "The file changed since the suggestion. Ask again."));
    else p.onChange(out);
  };
  /** Closes the sheet without applying (Skip, Esc, a tap outside, a swipe down). */
  const dismissNext = () => {
    setNextEdit(null);
    setWhy(null);
  };
  /**
   * CD-13's third action: the model says in one short sentence, in the person's language, why this suggested edit
   * helps. It asks the backend directly (no chat message) and the answer appears under the diff.
   */
  const askWhy = async () => {
    const n = nextEdit;
    if (!n || why?.loading) return;
    setWhy({ text: "", loading: true });
    try {
      const r = await api<{ why?: string; off?: boolean }>("/api/code/next-edit-why", { method: "POST", body: { text: n.doc, line: n.edit.startLine, language: p.language ?? "", path: p.path, edit: n.edit, lang: getLocale() } });
      if (r.off) {
        setWhy(null);
        toast(L("בחרו מודל להצעות קוד בהגדרות ← מודלים פעילים ← \"הצעות קוד תוך כדי כתיבה\".", "Choose a model for code suggestions in Settings → Active models → \"Code suggestions while typing\"."));
      } else if (!r.why) {
        setWhy(null);
        toast(L("המודל לא ענה.", "The model did not answer."));
      } else setWhy({ text: r.why, loading: false });
    } catch (e) {
      setWhy(null);
      toast((e as Error).message);
    }
  };
  return (
    <div className="code-editor-wrap">
      {!p.readOnly && (
        <div className="row code-toolbar" dir="ltr" role="toolbar" aria-label={L("כלי עריכה", "Editing tools")}>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => ref.current?.suggest()} title={L("השלמה (Ctrl+Space)", "Suggestions (Ctrl+Space)")}>💡 {L("השלמה", "Suggest")}</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} disabled={completing} onClick={() => void complete()} title={L("המודל ממשיך את הקוד מהסמן", "The model continues the code at the cursor")}>{completing ? "…" : `✨ ${L("השלם", "Complete")}`}</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} disabled={asking} onClick={() => void askNextEdit()} title={L("המודל מציע את העריכה הבאה", "The model suggests the next edit")}>{asking ? "…" : `🪄 ${L("עריכה הבאה", "Next edit")}`}</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => ref.current?.insert("    ")} title="Tab">⇥</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => ref.current?.undo()} title={L("בטל (Ctrl+Z)", "Undo (Ctrl+Z)")} aria-label={L("בטל", "Undo")}>↶</button>
          <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => ref.current?.redo()} title={L("חזור (Ctrl+Y)", "Redo (Ctrl+Y)")} aria-label={L("חזור", "Redo")}>↷</button>
          {p.onDefinition && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => p.onDefinition!(wordAtCursor())} title={L("עבור להגדרה של המילה שבסמן", "Go to the definition of the word at the cursor")}>↪ {L("הגדרה", "Definition")}</button>
          )}
          {editors.length > 0 && !onTouch && (
            <select className="code-look" value={lookOf} onChange={(e) => { setLookOf(e.target.value); void chooseIde(e.target.value); }} title={L("המראה של הקוד: כמו בעורך שלך", "How the code looks: like your editor")} aria-label={L("מראה הקוד", "Code look")}>
              <option value="">{L("מראה KesherAI", "KesherAI look")}</option>
              {editors.map((x) => <option key={x.id} value={x.id}>{L(`מראה ${x.name}`, `${x.name} look`)}</option>)}
            </select>
          )}
          {p.fullPath && target && (
            <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => void openThere()} title={L(`פתח את הקובץ ב-${target.name} בשורה של הסמן`, `Open the file in ${target.name} at the cursor's line`)}>↗ {target.name}</button>
          )}
        </div>
      )}
      <Suspense fallback={<div className={`code-editor ${p.className ?? ""}`} />}>
        <Engine ref={ref} {...p} />
      </Suspense>
      {nextEdit && <NextEditSheet path={p.path} doc={nextEdit.doc} edit={nextEdit.edit} why={why} onWhy={() => void askWhy()} onApply={applyNext} onDismiss={dismissNext} />}
    </div>
  );
}
