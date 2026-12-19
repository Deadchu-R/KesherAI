import { useEffect, useState } from "react";
import { api } from "./api";
import { getLocale, he$ } from "./i18n";
import { toast } from "./library";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** What `GET /api/engines/llamacpp/installs` answers (the parts this card uses). */
interface InstallsView {
  current: string | null;
  pin: string | null;
  installs: Array<{ tag: string; at: string; present: boolean; inUse: boolean }>;
}

/**
 * "Stay on this llama.cpp build": pins the engine to the build in use (or another one installed here), so installs
 * and Update take only that build, checked against its recorded hash. Unpinned, Update offers the newest again.
 */
export function EnginePin() {
  const [v, setV] = useState<InstallsView | null>(null);
  const load = () => void api<InstallsView>("/api/engines/llamacpp/installs").then(setV, () => setV(null));
  useEffect(load, []);
  if (!v?.current) return null;
  const put = async (tag: string | null) => {
    try {
      await api("/api/engines/llamacpp/pin", { method: "PUT", body: { tag } });
      toast(tag ? L(`llama.cpp נשאר על ${tag}`, `llama.cpp stays on ${tag}`) : L("llama.cpp יציע שוב את הגרסה החדשה ביותר", "llama.cpp offers the newest build again"));
      load();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const tags = [...new Set([v.current, ...v.installs.filter((i) => i.present).map((i) => i.tag), ...(v.pin ? [v.pin] : [])])];
  return (
    <label className="row wrap small engine-pin">
      <span className="grow">{L("גרסת llama.cpp", "llama.cpp build")}</span>
      <select dir="ltr" value={v.pin ?? ""} onChange={(e) => void put(e.target.value || null)} aria-label={L("להישאר על גרסת llama.cpp", "Stay on a llama.cpp build")}>
        <option value="">{L("החדשה ביותר (עדכון בלחיצה)", "Newest (update on a tap)")}</option>
        {tags.map((t) => <option key={t} value={t}>{L(`להישאר על ${t}`, `Stay on ${t}`)}</option>)}
      </select>
    </label>
  );
}
