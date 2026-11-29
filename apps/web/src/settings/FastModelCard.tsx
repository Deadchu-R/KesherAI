import { useEffect, useState } from "react";
import { api } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { gateModelChoices } from "../chat/gate-view";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What GET/PUT /api/gate answers (core routes/gate.ts). */
interface GateView {
  available: boolean;
  on: boolean;
  settings: { on: boolean; model: string; threads: number; translate: boolean; defaultForNew: boolean };
}

/**
 * Settings › Computer (and PC Health) → "Fast CPU model": the chat gate (core gate/chat-gate.ts) — a small model on the
 * processor that answers short things at once, says "got it, loading X" for heavy ones, plans multi-model jobs and
 * translates the big model's answers. On/off, its model file, threads and translation. Works from the phone too.
 */
export function FastModelCard() {
  const [v, setV] = useState<GateView | null>(null);
  const [files, setFiles] = useState<Array<{ file: string; gb: number }>>([]);
  useEffect(() => {
    void api<GateView>("/api/gate").then(setV, () => undefined);
    void api<Array<{ name: string; size: number; gguf?: boolean }>>("/api/models/local").then((r) => setFiles(gateModelChoices(r)), () => undefined);
  }, []);
  const put = (body: Partial<GateView["settings"]>) => void api<GateView>("/api/gate", { method: "PUT", body }).then(setV, (e: Error) => toast(e.message));
  if (!v?.available) return null;
  const s = v.settings;
  return (
    <section className="card stack fast-model">
      <div className="row wrap">
        <h2 className="grow">⚡ {L("מודל מהיר על המעבד", "Fast CPU model")}</h2>
        <label className="row small"><input type="checkbox" checked={s.on} onChange={(e) => put({ on: e.target.checked })} /> {s.on ? L("פועל", "On") : L("כבוי", "Off")}</label>
      </div>
      <p className="muted small">{L("מודל קטן על המעבד עונה מיד על דברים קצרים, אומר \"קיבלתי, טוען…\" לשאלות כבדות, מתכנן עבודות של כמה מודלים ומתרגם לעברית — בלי לטעון את כרטיס המסך.", "A small model on the processor answers short things at once, says \"got it, loading…\" for heavy ones, plans multi-model jobs and translates to Hebrew — without loading the graphics card.")}</p>
      <label className="stack small">
        <span>{L("קובץ המודל", "Model file")}</span>
        <select dir="ltr" value={s.model} disabled={!s.on} onChange={(e) => put({ model: e.target.value })}>
          <option value="">{L("כמו צ'אט המשימות (ברירת מחדל)", "Same as the task chat (default)")}</option>
          {s.model && !files.some((f) => f.file === s.model) && <option value={s.model}>{s.model}</option>}
          {files.map((f) => <option key={f.file} value={f.file}>{`${f.file} · ${f.gb} GB`}</option>)}
        </select>
      </label>
      <label className="row small">
        <span className="grow">{L("ליבות (0 = אוטומטי)", "Threads (0 = automatic)")}</span>
        <select dir="ltr" value={s.threads} disabled={!s.on} aria-label={L("ליבות", "Threads")} onChange={(e) => put({ threads: Number(e.target.value) })}>
          {[0, 2, 4, 6, 8, 12, 16].map((n) => <option key={n} value={n}>{n || L("אוטו", "auto")}</option>)}
        </select>
      </label>
      <label className="row small"><input type="checkbox" checked={s.defaultForNew} onChange={(e) => put({ defaultForNew: e.target.checked })} /> <span className="grow">{L("מומלץ: מודל מהיר על המעבד — צ'אטים חדשים מתחילים ב\"מהיר על המעבד · מנתב\" (צ'אטים קיימים לא משתנים; גם כשהשער כבוי)", "Recommended: fast CPU model — new chats start on \"Fast (CPU) · routes\" (existing chats stay as they are; works even while the gate is off)")}</span></label>
      <label className="row small"><input type="checkbox" checked={s.translate} disabled={!s.on} onChange={(e) => put({ translate: e.target.checked })} /> <span className="grow">{L("לתרגם לעברית את תשובות המודל הגדול כשכותבים בעברית (המקור נשאר בלחיצה)", "Translate the big model's answers to Hebrew when you write Hebrew (the original stays one tap away)")}</span></label>
    </section>
  );
}
