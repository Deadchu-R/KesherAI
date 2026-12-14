import { listOf } from "../safe-answer";
import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { LightJobsRow, type LightJobs, type LightJobsChange } from "./LightJobsRow";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

interface Model { id: string; name: string; category?: string }

/**
 * Settings → Models → the model team (design ModelTeam, RESEARCH_LOG "Hebrew answers while coding"): the coding model
 * works with the user's own words; when its final answer comes out in another language or with mixed alphabets, the
 * translator puts the prose into the user's language and leaves code, files and commands as they are.
 */
export function ModelTeamSection() {
  const [translator, setTranslator] = useState<string | null>(null);
  const [toolCap, setToolCap] = useState(24);
  const [smallTurns, setSmallTurns] = useState(true);
  const [shortAnswers, setShortAnswers] = useState(true);
  const [stopOnLow, setStopOnLow] = useState(true);
  const [guardAdvise, setGuardAdvise] = useState(true);
  // The default noise filter of command output in chats (agent output-filter.ts): off / light / normal / strict.
  const [outFilter, setOutFilter] = useState("light");
  // The small model's light jobs (light-model.ts): titles, tags, query rewrite; each off by default.
  const [light, setLight] = useState<LightJobs | null>(null);
  // Long command output shortened by a small local model (agent distill.ts): off by default; "" = the model beside.
  const [distill, setDistill] = useState(false);
  const [distillModel, setDistillModel] = useState("");
  const [ggufs, setGgufs] = useState<Array<{ path: string; name: string }>>([]);
  const [models, setModels] = useState<Model[]>([]);
  // Downloaded translation models (TranslateGemma…): chosen by file, loaded beside the main model when needed.
  const [files, setFiles] = useState<Array<{ path: string; name: string }>>([]);
  useEffect(() => {
    void api<LightJobs>("/api/light-jobs").then(setLight, () => undefined);
  }, []);
  useEffect(() => {
    void api<{ translator: string; toolCap?: number; smallTurns?: boolean; shortAnswers?: boolean; stopOnLowMemory?: boolean; runGuardAdvise?: boolean; outputFilter?: string; distill?: boolean; distillModel?: string }>("/api/model-team").then((r) => {
      setTranslator(r.translator);
      if (r.toolCap) setToolCap(r.toolCap);
      setSmallTurns(r.smallTurns !== false);
      setShortAnswers(r.shortAnswers !== false);
      setStopOnLow(r.stopOnLowMemory !== false);
      setGuardAdvise(r.runGuardAdvise !== false);
      setOutFilter(r.outputFilter ?? "light");
      setDistill(r.distill === true);
      setDistillModel(r.distillModel ?? "");
    }, () => undefined);
    void api<{ models?: unknown }>("/api/models").then((r) => setModels(listOf<Model>(r?.models).filter((m) => (m.category ?? "chat") === "chat")), () => undefined);
    void api<unknown>("/api/models/local").then((raw) => {
      const r = listOf<{ path: string; name: string; gguf?: boolean; source?: string }>(raw).filter((m) => typeof m.name === "string");
      const short = (m: { path: string; name: string }) => ({ path: m.path, name: m.name.split(/[\\/]/).pop()!.replace(/\.gguf$/i, "") });
      setFiles(r.filter((m) => m.gguf && m.source === "KesherAI" && /translat/i.test(m.name)).map(short));
      setGgufs(r.filter((m) => m.gguf).map(short));
    }, () => undefined);
  }, []);
  if (translator === null) return null;
  const save = (v: string) => {
    setTranslator(v);
    void api("/api/model-team", { method: "PUT", body: { translator: v } }).catch((e: Error) => toast(e.message));
  };
  const saveSmall = (on: boolean) => {
    setSmallTurns(on);
    void api("/api/model-team", { method: "PUT", body: { smallTurns: on } }).catch((e: Error) => toast(e.message));
  };
  const saveShort = (on: boolean) => {
    setShortAnswers(on);
    void api("/api/model-team", { method: "PUT", body: { shortAnswers: on } }).catch((e: Error) => toast(e.message));
  };
  const saveGuard = (on: boolean) => {
    setGuardAdvise(on);
    void api("/api/model-team", { method: "PUT", body: { runGuardAdvise: on } }).catch((e: Error) => toast(e.message));
  };
  const saveFilter = (v: string) => {
    setOutFilter(v);
    void api("/api/model-team", { method: "PUT", body: { outputFilter: v } }).catch((e: Error) => toast(e.message));
  };
  const saveDistill = (body: { distill?: boolean; distillModel?: string }) => {
    if (body.distill !== undefined) setDistill(body.distill);
    if (body.distillModel !== undefined) setDistillModel(body.distillModel);
    void api("/api/model-team", { method: "PUT", body }).catch((e: Error) => toast(e.message));
  };
  const saveLight = (change: LightJobsChange) => {
    setLight((v) => (v ? { ...v, ...change } : v));
    void api<LightJobs>("/api/light-jobs", { method: "PUT", body: change }).then(setLight, (e: Error) => toast(e.message));
  };
  const saveStopOnLow = (on: boolean) => {
    setStopOnLow(on);
    void api("/api/model-team", { method: "PUT", body: { stopOnLowMemory: on } }).catch((e: Error) => toast(e.message));
  };
  const saveCap = (n: number) => {
    setToolCap(n);
    void api("/api/model-team", { method: "PUT", body: { toolCap: n } }).catch((e: Error) => toast(e.message));
  };
  return (
    <section className="card stack" id="settings-model-team">
      <h2>{L("צוות המודלים", "The model team")}</h2>
      <p className="muted small">{L("המודל של הצ'אט מקבל את מה שכתבת כמו שהוא. אם התשובה שלו יוצאת באנגלית או עם אותיות משפות אחרות, המתרגם מעביר את הטקסט לשפה שבה כתבת. קוד, קבצים ופקודות נשארים כמו שהם.", "The chat's model gets your words as they are. When its answer comes out in English or with letters of other languages, the translator puts the text into the language you wrote in. Code, files and commands stay as they are.")}</p>
      <label className="row">
        <span className="grow">🗣️ {L("המתרגם", "The translator")}</span>
        <select value={translator} onChange={(e) => save(e.target.value)} aria-label={L("המתרגם", "The translator")}>
          <option value="main">{L("המודל של הצ'אט", "The chat's own model")}</option>
          {files.map((f) => <option key={f.path} value={f.path}>🌐 {f.name} {L("(מודל תרגום, נטען ליד הראשי)", "(translation model, loaded beside the main one)")}</option>)}
          {models.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          <option value="off">{L("כבוי", "Off")}</option>
        </select>
      </label>
      <p className="muted small">{L("מודל תרגום קטן (TranslateGemma) מהיר יותר מהמודל הגדול. הורד אותו מעמוד המודלים ובחר אותו כאן.", "A small translation model (TranslateGemma) is faster than the big one. Download it on the Models page and choose it here.")}</p>
      <label className="row">
        <span className="grow">🧰 {L("כלים מלאים בכל סבב", "Tools in full per turn")}</span>
        <select value={toolCap} onChange={(e) => saveCap(Number(e.target.value))} aria-label={L("כלים מלאים בכל סבב", "Tools in full per turn")}>
          {[...new Set([12, 16, 24, 32, 48, toolCap])].sort((a, b) => a - b).map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      <p className="muted small">{L("במודל מקומי נשלחים במלואם רק הכלים שהסבב צריך, עד המספר הזה; השאר זמינים לפי שם (more_tools). פחות כלים = פחות טוקנים ותשובה מהירה יותר.", "On a local model only the tools a turn needs are sent in full, up to this number; the rest stay available by name (more_tools). Fewer tools = fewer tokens and a faster answer.")}</p>
      <label className="row">
        <input type="checkbox" checked={smallTurns} onChange={(e) => saveSmall(e.target.checked)} />
        <span className="grow">⚡ {L("הודעות פשוטות למודל הקטן", "Simple messages to the small model")}</span>
      </label>
      <p className="muted small">{L("כשמודל קטן טעון ליד הראשי (מודלים > צ'אט), הודעה קצרה ופשוטה (שלום, תודה, שאלה קצרה) נענית בו, מהר יותר. קוד, קבצים וכלים נשארים אצל המודל הראשי.", "When a small model is loaded beside the main one (Models > Chat), a short, simple message (hello, thanks, a short question) is answered by it, faster. Code, files and tools stay with the main model.")}</p>
      <label className="row">
        <input type="checkbox" checked={shortAnswers} onChange={(e) => saveShort(e.target.checked)} />
        <span className="grow">✂️ {L("לענות כמו Claude (לסיים את העבודה, תשובות קצרות)", "Answer like Claude (finish the job, short answers)")}</span>
      </label>
      <p className="muted small">{L("במודל מקומי: אם התשובה הסופית ארוכה ומונה את כל השלבים שנעשו, או שנכתבה באנגלית למי שכתב בעברית, המודל מתבקש פעם אחת לכתוב אותה מחדש: מה יצא, הקובץ, והצעד הבא.", "On a local model: when the final answer is long and lists every step taken, or is in English for someone who wrote Hebrew, the model is asked once to rewrite it: what came out, the file, and the next step.")}</p>
      <label className="row">
        <input type="checkbox" checked={stopOnLow} onChange={(e) => saveStopOnLow(e.target.checked)} />
        <span className="grow">🧠 {L("לעצור פקודות ברקע כשהזיכרון נגמר", "Stop background commands when memory runs low")}</span>
      </label>
      <p className="muted small">{L("כשהמחשב כמעט בלי זיכרון פנוי, הפקודה החדשה ביותר שרצה ברקע נעצרת ראשונה, והצ'אט והטלפון מקבלים הודעה.", "When the computer is almost out of free memory, the newest background command is stopped first, and the chat and the phone are told.")}</p>
      <label className="row">
        <input type="checkbox" checked={distill} onChange={(e) => saveDistill({ distill: e.target.checked })} />
        <span className="grow" dir="auto">🗜️ {L("לקצר פלט ארוך של פקודות במודל מקומי קטן", "Shorten long command output with a small local model")}</span>
      </label>
      <p className="muted small" dir="auto">{L("פלט של פקודה, בדיקות או בנייה מעל 3000 תווים נשלח עם המטרה שלך למודל קטן, והסוכן מקבל רק את השגיאות, הקבצים, המספרים ושורת הסיום. המקור המלא נשמר והסוכן יכול לפתוח אותו. שגיאות אבטחה, מפתחות ופלט שביקשת במלואו לא מקוצרים, ובלי מודל הפלט עובר כמו שהוא. המדידה בדף השימוש.", "Command, test or build output over 3000 characters goes with your goal to a small model, and the agent gets only the errors, files, numbers and the last line. The full original is kept and the agent can open it. Security errors, keys and output you asked for in full are never shortened; with no model the output passes unchanged. The measure is on the Usage page.")}</p>
      {distill && (
        <label className="row">
          <span className="grow" dir="auto">{L("המודל המקצר", "Shortening model")}</span>
          <select value={distillModel} onChange={(e) => saveDistill({ distillModel: e.target.value })} style={{ maxWidth: "60%", minWidth: 0 }}>
            <option value="">{L("המודל שטעון ליד הראשי", "The model beside the main one")}</option>
            {ggufs.map((f) => <option key={f.path} value={f.path}>{f.name} ({L("נטען רק לקריאה", "loaded only for the call")})</option>)}
          </select>
        </label>
      )}
      {light && (
        <>
          <h3 dir="auto">🪶 {L("עבודות קלות למודל קטן", "Small-model light jobs")}</h3>
          <LightJobsRow value={light} save={saveLight} />
        </>
      )}
      <label className="row">
        <span className="grow" dir="auto">🧹 {L("ניקוי פלט של פקודות", "Command output cleanup")}</span>
        <select value={outFilter} onChange={(e) => saveFilter(e.target.value)}>
          <option value="off">{L("כבוי (הכול)", "Off (everything)")}</option>
          <option value="light">{L("קל (ברירת מחדל)", "Light (default)")}</option>
          <option value="normal">{L("רגיל", "Normal")}</option>
          <option value="strict">{L("חזק", "Strict")}</option>
        </select>
      </label>
      <p className="muted small" dir="auto">{L("מה מוסר מפלט של פקודה לפני שהמודל קורא אותו: קל מוריד צבעים, שורות התקדמות וחזרות; רגיל וחזק מקצרים עוד. פחות טוקנים, ואותו פלט נשמר כמו שהוא בהיסטוריה.", "What is removed from a command's output before the model reads it: light drops colours, progress lines and repeats; normal and strict shorten more. Fewer tokens; the history keeps the same filtered text.")}</p>
      <label className="row">
        <input type="checkbox" checked={guardAdvise} onChange={(e) => saveGuard(e.target.checked)} />
        <span className="grow" dir="auto">🧭 {L("להגיד כשנראה שהסוכן תקוע", "Say when the agent may be stuck")}</span>
      </label>
      <p className="muted small" dir="auto">{L("כשסבב לא מתקדם או חוזר על אותו צעד, מופיעה מתחת לו שורה קטנה עם \"רמז\" (הודעה מוצעת בתיבת הכתיבה, לא נשלחת לבד) ו\"עצור\". הצ'אט אף פעם לא נעצר לבד, והמודל לא רואה אותה. לא בצ'אטים עם דמות או קבוצה.", "When a turn makes no progress or repeats the same step, a small line under it offers \"Hint\" (a suggested message in the composer, never sent by itself) and \"Stop\". The chat is never stopped by itself, and the model does not see it. Not in persona or group chats.")}</p>
    </section>
  );
}
