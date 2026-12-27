import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "./api";
import { L } from "./disk-ui";
import { Button } from "./ui/Button.js";

interface RulesView {
  imported: boolean;
  name?: string;
  at?: string;
  total?: number;
  count?: number;
  skipped?: number;
  skippedList?: Array<{ name: string; reason: string }>;
  rules?: Array<{ id: string; name: string; source: string; targets: number }>;
  maxBytes: number;
}

/**
 * Imports a cleaner list (winapp2.ini or CleanerML) into the disk manager. The file is read in the browser and sent as
 * text, so it works the same from the phone (remote): nothing is run, every rule is "check" (7-day undo) and the
 * never-delete guard still decides. Shows how many rules were used, and why the rest were skipped.
 *
 * @param onChange - Called after a list is added or removed, so the recommendations are loaded again.
 */
export function DiskRulesImport({ onChange }: { onChange: () => void }) {
  const [v, setV] = useState<RulesView | undefined>();
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const load = useCallback(() => api<RulesView>("/api/pc-health/disk/rules").then(setV, () => undefined), []);
  useEffect(() => void load(), [load]);

  const pick = async (f: File | undefined) => {
    if (!f) return;
    setMsg("");
    if (v && f.size > v.maxBytes) {
      setMsg(L(`הקובץ גדול מדי (עד ${Math.round(v.maxBytes / 1048576)} MB)`, `The file is too big (up to ${Math.round(v.maxBytes / 1048576)} MB)`));
      return;
    }
    setBusy(true);
    try {
      const r = await api<RulesView>("/api/pc-health/disk/rules", { method: "POST", body: { text: await f.text(), name: f.name } });
      setV(r);
      setMsg(L(`נוספו ${r.count} כללים`, `Added ${r.count} rules`));
      onChange();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
      if (file.current) file.current.value = "";
    }
  };
  const clear = () =>
    void api<RulesView>("/api/pc-health/disk/rules", { method: "DELETE" }).then((r) => {
      setV(r);
      setMsg(L("הרשימה הוסרה", "The list was removed"));
      onChange();
    }, (e: Error) => setMsg(e.message));

  return (
    <details className="stack disk-rules-import">
      <summary>{L("רשימות ניקוי (winapp2 / CleanerML)", "Cleaner lists (winapp2 / CleanerML)")}{v?.imported ? ` · ${v.count}` : ""}</summary>
      <p className="muted small" dir="auto">
        {L(
          "אפשר להוסיף רשימת כללים מוכנה של הקהילה. הקובץ רק נקרא, לא מריצים ממנו כלום. כל כלל מסומן \"לבדיקה\" ועובר להסגר ל-7 ימים, ומקומות מוגנים (Windows, תוכנות, התיקיות שלך) תמיד נשארים.",
          "You can add a ready-made community rules list. The file is only read, nothing in it is run. Every rule is marked \"Check\" and goes to a 7-day quarantine, and protected places (Windows, programs, your own folders) always stay.",
        )}
      </p>
      {v?.imported && (
        <p className="small" dir="auto" role="status">
          <bdi dir="ltr" className="disk-path" style={{ display: "inline-block", maxInlineSize: "100%" }}>{v.name}</bdi>
          {L(` · ${v.count} כללים בשימוש מתוך ${v.total} · ${v.skipped} דולגו`, ` · ${v.count} rules used of ${v.total} · ${v.skipped} skipped`)}
        </p>
      )}
      <div className="row">
        <input ref={file} type="file" accept=".ini,.xml,.txt,text/*" hidden onChange={(e) => void pick(e.target.files?.[0])} aria-label={L("בחר קובץ כללים", "Choose a rules file")} />
        <Button type="button" disabled={busy} onClick={() => file.current?.click()}>{busy ? L("קורא…", "Reading…") : L("הוסף קובץ…", "Add a file…")}</Button>
        {v?.imported && <Button type="button" onClick={clear}>{L("הסר את הרשימה", "Remove the list")}</Button>}
      </div>
      {msg && <p className="small" role="status" dir="auto">{msg}</p>}
      {v?.imported && (v.skippedList?.length ?? 0) > 0 && (
        <details className="muted small">
          <summary>{L("למה דולגו", "Why some were skipped")}</summary>
          <ul className="disk-skipped">
            {v.skippedList!.slice(0, 20).map((s, i) => (
              <li key={i} dir="auto"><bdi dir="ltr">{s.name}</bdi>: {s.reason}</li>
            ))}
          </ul>
        </details>
      )}
    </details>
  );
}
