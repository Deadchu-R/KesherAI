import { useEffect, useState } from "react";
import { MTP_CHOICES, draftPreset, kvAdvice, kvWarning, mtpChoiceOf, splitEngineArgs, withoutSpec, type ModelLoadSettings, type SpecSupport } from "@kesher/shared";
import { api } from "./api";
import { getLocale } from "./i18n";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** What `GET /api/models/spec-support` says: the flags the installed engine's `--help` shows and whether the file has an MTP head. */
type SupportView = SpecSupport & { mtpHead: boolean; known: boolean };

/** Quotes an argument that has spaces, as the extra-arguments box shows it. */
const quote = (a: string) => (/\s/.test(a) ? `"${a}"` : a);

/**
 * The context-memory advice and the multi-token-prediction choice in Models > gear (docs/WORK_LIST.md #58 M5). Pure
 * choices on the form: nothing is saved until the dialog's own save, and no model is loaded (the support is read from
 * the engine's help text and the file's header). "Auto" leaves the engine's own choice (it already turns MTP on by
 * itself, 2 tokens ahead, for a file with the head). Works the same from the phone through the same server.
 *
 * @param p.path - The model file.
 * @param p.kv - The context memory type now chosen.
 * @param p.ctx - The context window text in the form (empty = automatic).
 * @param p.extra - The extra-arguments text in the form.
 * @param p.onKv - Sets the type.
 * @param p.onExtra - Sets the extra-arguments text.
 */
export function KvDraftChoices({ path, kv, ctx, extra, onKv, onExtra }: { path: string; kv: ModelLoadSettings["kv"]; ctx: string; extra: string; onKv: (kv: ModelLoadSettings["kv"]) => void; onExtra: (text: string) => void }) {
  const [support, setSupport] = useState<SupportView | null>(null);
  useEffect(() => void api<SupportView>(`/api/models/spec-support?path=${encodeURIComponent(path)}`).then(setSupport, () => setSupport(null)), [path]);
  const ctxN = Number(ctx) > 0 ? Number(ctx) : undefined;
  const advice = kvAdvice(ctxN);
  const warn = kvWarning(kv);
  const words = splitEngineArgs(extra);
  const chosen = mtpChoiceOf(words);
  const choose = (n: number | undefined) => {
    const rest = withoutSpec(words);
    const add = n === undefined ? [] : (draftPreset(support ?? { specType: false, mtp: false }, !!support?.mtpHead, n).extra ?? []);
    onExtra([...rest, ...add].map(quote).join(" "));
  };
  const probe = draftPreset(support ?? { specType: false, mtp: false }, !!support?.mtpHead, 2);
  const can = !!support && probe.extra !== undefined;
  const why = probe.why;
  return (
    <div className="stack" data-testid="kv-draft">
      {warn && <span className="small error" role="status" dir="auto" data-testid="kv-warning">{L(warn.he, warn.en)}</span>}
      {advice.kv && kv !== advice.kv && (
        <div className="row wrap">
          <button type="button" className="ghost" onClick={() => onKv(advice.kv)}>{L("הצע זיכרון הקשר 8 ביט", "Use 8-bit context memory")}</button>
          <span className="muted small" dir="auto">{L(advice.why.he, advice.why.en)}</span>
        </div>
      )}
      {support && (
        <div className="stack" data-testid="mtp-choice">
          <span className="small">{L("MTP: ניחוש טוקנים קדימה", "MTP: tokens guessed ahead")}</span>
          <div className="row wrap" role="group" aria-label={L("MTP: ניחוש טוקנים קדימה", "MTP: tokens guessed ahead")}>
            <button type="button" className={chosen === undefined ? "" : "ghost"} aria-pressed={chosen === undefined} onClick={() => choose(undefined)}>{L("אוטומטי", "Auto")}</button>
            {MTP_CHOICES.map((n) => <button key={n} type="button" className={chosen === n ? "" : "ghost"} aria-pressed={chosen === n} disabled={!can} onClick={() => choose(n)}>{n}</button>)}
          </div>
          {!can && <span className="muted small" dir="auto" data-testid="draft-why">{L(why.he, why.en)}</span>}
          {can && <span className="muted small" dir="auto">{L("אוטומטי = המנוע מפעיל MTP בעצמו (2 טוקנים) כשיש ראש. בחירה כאן קובעת מספר אחר לקובץ הזה.", "Auto = the engine turns MTP on by itself (2 tokens) when there is a head. A choice here sets another number for this file.")}</span>}
        </div>
      )}
    </div>
  );
}
