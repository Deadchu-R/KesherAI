import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { createConversation, refreshLibrary, toast } from "../library";
import { ModelMenu } from "../ModelMenu";
import { refreshPersonas, usePersonas, type Persona } from "../Personas";
import { useModels } from "../useModels";
import { Select } from "../ui/Select";
import { Segmented } from "../ui/Segmented";
import { categoryStyle } from "../category-hue";
import { groupByKind, personaKind, PERSONA_KINDS, type PersonaKind } from "../editable-groups";
import { useRowWindow } from "../list-window";
import { ShowMoreRows } from "../ShowMoreRows";
import { Button } from "../ui/Button";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
type Draft = Omit<Persona, "id"> & { id?: string };
const HE_NAMES: Record<string, string> = { "Unity mentor": "מנטור Unity", "Code reviewer": "סוקר קוד", Translator: "מתרגם", Editor: "עורך לשון", Teacher: "מורה" };
const KIND_NAME: Record<PersonaKind, [string, string]> = { agent: ["סוכנים", "Agents"], knowledge: ["עם מאגר ידע", "With a knowledge base"], chat: ["שיחה", "Chat"] };
const localName = (n: string) => (getLocale() === "he" ? HE_NAMES[n] ?? n : n);

/** Personas: saved assistants with their own instructions, model and knowledge base. */
export function PersonasPage() {
  const personas = usePersonas();
  const { models } = useModels("chat");
  const [templates, setTemplates] = useState<Draft[]>([]);
  const [bases, setBases] = useState<string[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [describe, setDescribe] = useState("");
  const [building, setBuilding] = useState(false);
  const [web, setWeb] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [topic, setTopic] = useState("");
  const [kind, setKind] = useState<PersonaKind | "all">("all");
  const light = document.documentElement.dataset.light === "1";
  // Agent Builder: the chat model writes the assistant from a description; you review it before saving.
  const build = async () => {
    if (!describe.trim()) return;
    setBuilding(true);
    try {
      setDraft(await api<Draft>("/api/personas/build", { method: "POST", body: { description: describe, web } }));
      setDescribe("");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBuilding(false);
    }
  };
  useEffect(() => {
    void api<{ templates: Draft[] }>("/api/personas").then((r) => setTemplates(r.templates), () => undefined);
    void api<{ bases: Array<{ name: string }> }>("/api/knowledge").then((r) => setBases(r.bases.map((b) => b.name)), () => undefined);
  }, []);
  // Refresh research: new web facts and pages for this assistant; shown in the form, saved only when you press Save.
  const refreshResearch = async () => {
    if (!draft) return;
    setRefreshing(true);
    try {
      const r = await api<{ instructions: string; facts: string[]; sources: Array<{ title: string; url: string }>; added: number; found: boolean }>("/api/personas/refresh-research", { method: "POST", body: { name: draft.name, instructions: draft.instructions, topic: topic.trim() || undefined, sources: draft.sources ?? [] } });
      if (!r.found) toast(L("לא נמצא מידע חדש ברשת", "Nothing new found on the web"));
      else {
        setDraft({ ...draft, instructions: r.instructions, sources: r.sources });
        toast(L(`עודכנו ${r.facts.length} עובדות, ${r.added} מקורות חדשים. בדקו ושמרו.`, `Updated ${r.facts.length} facts, ${r.added} new sources. Review and save.`));
      }
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setRefreshing(false);
    }
  };
  const save = async () => {
    if (!draft) return;
    try {
      // The web sources the builder read stay with the persona, so it can be reused and checked later.
      await api("/api/personas", { method: "POST", body: draft });
      setDraft(null);
      await refreshPersonas();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = async (p: Persona) => {
    if (!confirm(L(`למחוק את "${p.name}"?`, `Delete "${p.name}"?`))) return;
    await api(`/api/personas/${p.id}`, { method: "DELETE" }).catch((e: Error) => toast(e.message));
    await refreshPersonas();
  };
  const chat = async (p: Persona) => {
    const id = await createConversation({ kind: "chat", personaId: p.id, ...(p.modelId ? { modelId: p.modelId } : {}) }).catch((e: Error) => (toast(e.message), ""));
    if (id) void refreshLibrary().catch(() => undefined);
  };
  const filtered = kind === "all" ? personas : personas.filter((p) => personaKind(p) === kind);
  const win = useRowWindow(filtered, { step: 40, resetKey: kind, keep: (p) => draft?.id === p.id });
  return (
    <div className="page personas">
      <div className="page-head">
        <h1>{L("פרסונות", "Personas")}</h1>
        <p className="muted">{L("עוזרים שמורים עם הוראות משלהם — ואם תרצו גם מודל ומאגר ידע משלהם. בוחרים פרסונה בתיבת ההודעה, ואפשר להחליף באמצע שיחה.", "Saved assistants with their own instructions, and if you like their own model and knowledge base. Pick one in the message box; you can switch in the middle of a chat.")}</p>
      </div>
      {draft ? (
        <form className="card kb-form" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          {draft.sources?.length ? (
            <details className="small">
              <summary>{L(`נכתב בעזרת ${draft.sources.length} מקורות מהאינטרנט`, `Written with ${draft.sources.length} web sources`)}</summary>
              <ul>{draft.sources.map((x) => <li key={x.url} style={{ overflowWrap: "anywhere" }}><a href={x.url} target="_blank" rel="noreferrer noopener" dir="auto">{x.title || x.url}</a></li>)}</ul>
            </details>
          ) : null}
          <div className="row">
            <label className="persona-icon">{L("סמל", "Icon")}<input value={draft.icon ?? ""} onChange={(e) => setDraft({ ...draft, icon: e.target.value })} maxLength={4} /></label>
            <label className="grow">{L("שם", "Name")}<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} autoFocus /></label>
          </div>
          {draft.sources?.length || draft.id ? (
            <div className="persona-refresh stack">
              <input dir="auto" value={topic} maxLength={300} onChange={(e) => setTopic(e.target.value)} placeholder={L("מה לחפש מחדש (לא חובה)", "What to look up again (optional)")} aria-label={L("נושא לרענון", "Topic to refresh")} />
              <button type="button" disabled={refreshing || !draft.name.trim() || !draft.instructions.trim()} onClick={() => void refreshResearch()}>{refreshing ? L("קורא ברשת…", "Reading the web…") : L("🔄 רענון מחקר מהרשת", "🔄 Refresh web research")}</button>
              <span className="muted small">{L("מוסיף בסוף ההוראות בלוק \"Web notes\" חדש במקום הישן, ומוסיף מקורות. שום דבר לא נשמר עד ששומרים.", "Puts a new \"Web notes\" block at the end of the instructions in place of the old one, and adds sources. Nothing is saved until you press Save.")}</span>
            </div>
          ) : null}
          <label>{L("הוראות — מי היא, איך היא עונה, מה חשוב לה", "Instructions — who it is, how it answers, what matters")}<textarea rows={7} dir="auto" value={draft.instructions} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} /></label>
          <div className="row">
            <span className="muted small">{L("מודל:", "Model:")}</span>
            <ModelMenu models={models} value={draft.modelId ?? ""} onChange={(id) => setDraft({ ...draft, modelId: id })} />
            {draft.modelId && <button type="button" className="as-link" onClick={() => { const { modelId: _m, ...rest } = draft; setDraft(rest); }}>{L("המודל הרגיל", "Usual model")}</button>}
          </div>
          {!!bases.length && (
            <label>
              {L("מאגר ידע לחפש בו קודם", "Knowledge base to search first")}
              <Select value={draft.knowledge ?? ""} onChange={(e) => setDraft({ ...draft, knowledge: e.target.value })}>
                <option value="">{L("ללא", "None")}</option>
                {bases.map((b) => <option key={b} value={b}>{b}</option>)}
              </Select>
            </label>
          )}
          {/* As an agent (like Claude Code's subagents): a chat's model hands it a part of a job when this fits. */}
          <label>
            {L("גם כסוכן: מתי לתת לו עבודה (לא חובה)", "Also as an agent: when to hand it work (optional)")}
            <input dir="auto" value={draft.agentWhen ?? ""} placeholder={L("למשל: לבדוק קוד Unity לבעיות ביצועים", "e.g. checking Unity code for performance problems")} onChange={(e) => setDraft({ ...draft, agentWhen: e.target.value })} />
            <span className="muted small">{L("המודל בצ'אט יעביר לו חלק מהעבודה כשזה מתאים, או כשכותבים @השם. הסוכן קורא ומחפש ומחזיר דוח.", "The chat's model hands it part of a job when this fits, or when you write @its name. The agent reads and searches, and reports back.")}</span>
          </label>
          {draft.agentWhen?.trim() && (
            <label className="check">
              <input type="checkbox" checked={!!draft.agentWrite} onChange={(e) => setDraft({ ...draft, agentWrite: e.target.checked })} />
              {L("גם משנה קבצים (בסשן קוד של פרויקט git: בעותק משלו, והשינויים חוזרים כ-diff שהמודל מחליט מה לקחת — באישורך)", "Also changes files (in a code session of a git project: in its own copy; its changes come back as a diff the model takes from, with your approval)")}
            </label>
          )}
          <details className="persona-more">
            <summary>{L("עוד: איך המודל כותב, והצעות פתיחה", "More: how the model writes, and opening suggestions")}</summary>
            <label>
              {L(`טמפרטורה: ${draft.params?.temperature ?? L("ברירת המחדל של המודל", "the model's default")}`, `Temperature: ${draft.params?.temperature ?? "the model's default"}`)}
              <input type="range" min={0} max={2} step={0.1} value={draft.params?.temperature ?? 0.7} onChange={(e) => setDraft({ ...draft, params: { ...draft.params, temperature: Number(e.target.value) } })} />
              <span className="muted small">{L("נמוך = יציב ומדויק (קוד), גבוה = מגוון ויצירתי (כתיבה).", "Low = steady and exact (code), high = varied and creative (writing).")}</span>
            </label>
            {draft.params?.temperature !== undefined && <button type="button" className="as-link small" onClick={() => { const { temperature: _t, ...rest } = draft.params ?? {}; setDraft({ ...draft, params: rest }); }}>{L("חזרה לברירת המחדל", "Back to the default")}</button>}
            <label>
              {L("הצעות פתיחה (אחת בכל שורה), מוצגות כשמתחילים צ'אט איתה", "Opening suggestions (one per line), shown when a chat starts with it")}
              <textarea rows={3} dir="auto" value={(draft.starters ?? []).join("\n")} onChange={(e) => setDraft({ ...draft, starters: e.target.value.split("\n") })} />
            </label>
          </details>
          <div className="row">
            <button type="submit" className="primary" disabled={!draft.name.trim() || !draft.instructions.trim()}>{L("שמור", "Save")}</button>
            <button type="button" onClick={() => setDraft(null)}>{L("ביטול", "Cancel")}</button>
          </div>
        </form>
      ) : (
        <>
        <form className="card stack builder" onSubmit={(e) => { e.preventDefault(); void build(); }}>
          <strong>{L("תאר עוזר במילים", "Describe an assistant in words")}</strong>
          <textarea rows={3} dir="auto" value={describe} onChange={(e) => setDescribe(e.target.value)} placeholder={L("למשל: עוזר שעובר על קוד Unreal C++ שלי, מסביר באגים בעברית ומציע תיקונים קצרים", "e.g. An assistant that reviews my Unreal C++ code, explains bugs simply and suggests short fixes")} />
          <label className="row small check-row"><input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} /><span className="grow">{L("לחפש קודם באינטרנט (סגנון, מונחים, עובדות) ולהשתמש במה שנמצא", "Search the web first (style, terms, facts) and use what it finds")}</span></label>
          <div className="row">
            <span className="muted small grow">{L("מודל הצ'אט כותב שם, הוראות, טמפרטורה והצעות פתיחה, ובוחר מודל ומאגר ידע מתאימים. תראה הכול ותוכל לשנות לפני שמירה.", "The chat model writes a name, instructions, a temperature and opening suggestions, and picks a fitting model and knowledge base. You see it all and can change it before saving.")}</span>
            <button type="submit" className="primary" disabled={building || !describe.trim()}>{building ? (web ? L("מחפש וכותב…", "Searching and writing…") : L("בונה…", "Building…")) : L("בנה עוזר", "Build it")}</button>
          </div>
        </form>
        <div className="row"><button type="button" className="primary" onClick={() => setDraft({ name: "", instructions: "" })}>{L("+ פרסונה חדשה", "+ New persona")}</button></div>
        </>
      )}
      {personas.length > 1 && (
        <Segmented aria-label={L("סינון פרסונות", "Filter personas")} value={kind} onChange={setKind} options={[
          { id: "all", label: L("הכול", "All") },
          ...PERSONA_KINDS.map((k) => ({ id: k, label: L(...KIND_NAME[k]) })),
        ]} />
      )}
      {groupByKind(win.rows, PERSONA_KINDS, personaKind, kind).map((g) => (
        <section key={g.kind} className="stack list-group cat-coded" style={categoryStyle(g.kind, light)}>
          <h2>{L(...KIND_NAME[g.kind])}</h2>
          {g.items.map((p) => (
            <section key={p.id} className="card persona-card">
              <div className="row">
                <span className="persona-mark" aria-hidden>{p.icon || p.name.slice(0, 1)}</span>
                <strong>{p.name}</strong>
                {p.agentWhen && <span className="pill small" title={p.agentWhen}>{L("סוכן", "Agent")}</span>}
                <span className="muted small">{[p.modelId?.split("/").slice(-1)[0], p.knowledge && `${L("ידע", "Knowledge")}: ${p.knowledge}`].filter(Boolean).join(" · ")}</span>
                <span className="grow" />
                <button type="button" className="primary" onClick={() => void chat(p)}>{L("שיחה חדשה", "New chat")}</button>
                <button type="button" onClick={() => setDraft(p)}>{L("עריכה", "Edit")}</button>
                <button type="button" onClick={() => void remove(p)}>{L("מחיקה", "Delete")}</button>
              </div>
              <p className="muted small persona-text" dir="auto">{p.instructions.length > 220 ? `${p.instructions.slice(0, 220)}…` : p.instructions}</p>
            </section>
          ))}
        </section>
      ))}
      <ShowMoreRows hidden={win.hidden} onMore={win.more} />
      {!draft && <FoundPersonas />}
      {!draft && <PersonaFile />}
      {!draft && (
        <section className="card">
          <h2>{L("להתחיל מתבנית", "Start from a template")}</h2>
          <div className="persona-templates">
            {templates.map((tp) => (
              <button key={tp.name} type="button" onClick={() => setDraft({ ...tp, name: localName(tp.name) })}>
                <span aria-hidden>{tp.icon}</span> {localName(tp.name)}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

interface FoundPersona { app: string; name: string; instructions: string; params?: { temperature?: number }; starters?: string[]; have: boolean }

/**
 * Personas other apps on this computer have: LM Studio presets and Ollama
 * models made with a Modelfile, added in one click (with their settings and
 * example openings). Computer only; hidden when there are none.
 */
function FoundPersonas() {
  const [found, setFound] = useState<FoundPersona[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    void api<{ found: FoundPersona[] }>("/api/personas/found").then((r) => setFound(r.found.filter((f) => !f.have)), () => setFound([]));
  }, []);
  if (!found.length) return null;
  const key = (f: FoundPersona) => `${f.app}\u0000${f.name}`;
  const add = async () => {
    setBusy(true);
    try {
      const items = found.filter((f) => picked.has(key(f))).map((f) => ({ app: f.app, name: f.name }));
      const r = await api<{ added: string[] }>("/api/personas/found/import", { method: "POST", body: { items } });
      toast(L(`נוספו ${r.added.length} פרסונות.`, `Added ${r.added.length} personas.`));
      setFound((fs) => fs.filter((f) => !picked.has(key(f))));
      setPicked(new Set());
      await refreshPersonas();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card stack">
      <h2>{L("נמצאו באפליקציות אחרות במחשב", "Found in other apps on this computer")}</h2>
      <p className="muted small">{L("presets של LM Studio ומודלים של Ollama שנבנו עם Modelfile. ההוראות, ההגדרות והדוגמאות שלהם עוברים, והקבצים המקוריים רק נקראים.", "LM Studio presets and Ollama models built with a Modelfile. Their instructions, settings and examples come along; the original files are only read.")}</p>
      <ul className="list">
        {found.map((f) => (
          <li key={key(f)}>
            <label className="row found-persona">
              <input type="checkbox" checked={picked.has(key(f))} onChange={(e) => setPicked((p) => { const n = new Set(p); if (e.target.checked) n.add(key(f)); else n.delete(key(f)); return n; })} />
              <span className="grow">
                <strong>{f.name}</strong> <span className="pill">{f.app}</span>
                <span className="muted small persona-text" dir="auto">{f.instructions.length > 160 ? `${f.instructions.slice(0, 160)}…` : f.instructions}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <div className="row"><Button variant="primary" type="button" disabled={!picked.size || busy} onClick={() => void add()}>{L(`הוסף ${picked.size || ""}`, `Add ${picked.size || ""}`)}</Button></div>
    </section>
  );
}

/**
 * Personas from an exported file: a LobeHub agent or Open WebUI's exported
 * models (.json). Works from the phone too (the file is uploaded).
 */
/**
 * The character card inside a PNG (SillyTavern's format): a text chunk named "ccv3" or "chara" holding the card's
 * JSON in base64. Read here, in the browser, so only the card's JSON is sent.
 *
 * @param png - The file's bytes.
 * @returns The card's JSON, or undefined when the picture has none.
 */
export function cardFromPng(png: Uint8Array): unknown {
  const found: Record<string, string> = {};
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  for (let at = 8; at + 12 <= png.length; ) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    if (type === "tEXt") {
      const body = png.subarray(at + 8, at + 8 + size);
      const zero = body.indexOf(0);
      const key = new TextDecoder("latin1").decode(body.subarray(0, zero));
      if (key === "chara" || key === "ccv3") found[key] = new TextDecoder("latin1").decode(body.subarray(zero + 1));
    }
    if (type === "IEND") break;
    at += 12 + size;
  }
  const b64 = found.ccv3 ?? found.chara;
  if (!b64) return undefined;
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))));
}

function PersonaFile() {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (file: File) => {
    setBusy(true);
    try {
      let data: unknown;
      try {
        // A character card is often a picture (PNG) with the card inside it as text.
        data = /\.png$/i.test(file.name) || file.type === "image/png" ? cardFromPng(new Uint8Array(await file.arrayBuffer())) : JSON.parse(await file.text());
      } catch {
        throw new Error(L("הקובץ אינו JSON.", "The file is not JSON."));
      }
      if (data === undefined) throw new Error(L("בתמונה הזו אין כרטיס דמות.", "This picture holds no character card."));
      const r = await api<{ source: string; added: string[] }>("/api/personas/import-file", { method: "POST", body: { data } });
      toast(L(`נוספו ${r.added.length} פרסונות מ-${r.source}.`, `Added ${r.added.length} personas from ${r.source}.`));
      await refreshPersonas();
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };
  return (
    <section className="card row">
      <span className="grow muted small">{L("יש לכם סוכן מ-LobeHub, מודלים שייצאתם מ-Open WebUI, או כרטיס דמות (SillyTavern, קובץ PNG או JSON)? ייבאו אותם כפרסונות, עם ההוראות וההגדרות שלהם.", "Have an agent from LobeHub, models you exported from Open WebUI, or a character card (SillyTavern, a PNG or JSON file)? Import them as personas, with their instructions and settings.")}</span>
      <Button type="button" disabled={busy} onClick={() => input.current?.click()}>{busy ? L("מייבא…", "Importing…") : L("ייבוא מקובץ", "Import a file")}</Button>
      <input ref={input} type="file" accept=".json,application/json,.png,image/png" hidden onChange={(e) => e.target.files?.[0] && void pick(e.target.files[0])} />
    </section>
  );
}
