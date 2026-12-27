import { useCallback, useEffect, useState, type FormEvent } from "react";
import { api } from "./api";
import { toast } from "./library";
import { groupPlaces, mapsUrl, toSave, type FindAnswer, type FindStatus, type SavedPlaceRow } from "./places-view";
import { L, openPage } from "./travel-ui";
import "./travel-page.css";
import { Button } from "./ui/Button";

/**
 * "Saved places": paste a link or a text, tick the places found in it and save; the saved ones grouped by country, city
 * and kind, with delete and "open in Maps". Everything through its own API (no chat); the places stay on the computer.
 */

const KIND_TEXT: Record<string, () => string> = {
  food: () => L("אוכל", "Food"),
  cafe: () => L("קפה", "Coffee"),
  sight: () => L("אתר", "Sight"),
  nature: () => L("טבע", "Nature"),
  stay: () => L("לינה", "Stay"),
  shop: () => L("חנות", "Shop"),
  nightlife: () => L("חיי לילה", "Nightlife"),
  other: () => L("אחר", "Other"),
};
const kindText = (k: string) => KIND_TEXT[k]?.() ?? k;

const STATUS_TEXT: Record<Exclude<FindStatus, "ok">, () => string> = {
  none: () => L("לא נמצאו מקומות.", "No places were found."),
  screenshot: () => L("אין בקישור טקסט קריא. שתפו צילום מסך במקום.", "The link has no readable text. Share a screenshot instead."),
  "no-model": () => L("צריך מודל מקומי טעון כדי למצוא מקומות.", "A loaded local model is needed to find places."),
  "no-vision": () => L("אין מודל ראייה מקומי מותקן, אז אי אפשר לקרוא תמונה.", "No local vision model is installed, so a picture cannot be read."),
  unreadable: () => L("לא הצלחנו לקרוא את הקישור. הדביקו את הכיתוב עצמו.", "The link could not be read. Paste the caption itself."),
};

/**
 * The tab.
 *
 * @param props - `initialText`: a link or caption handed over (a phone share), filled in but not searched.
 */
export function PlacesTab({ initialText }: { initialText?: string | undefined }) {
  const [text, setText] = useState(initialText ?? "");
  const [busy, setBusy] = useState(false);
  const [answer, setAnswer] = useState<FindAnswer>();
  const [ticked, setTicked] = useState<ReadonlySet<number>>(new Set());
  const [places, setPlaces] = useState<SavedPlaceRow[]>();
  const [sure, setSure] = useState<string>();
  const load = useCallback(() => void api<{ places: SavedPlaceRow[] }>("/api/travel/places").then((r) => setPlaces(r.places), (e: Error) => toast(e.message)), []);
  useEffect(load, [load]);
  const find = async (body: unknown) => {
    setBusy(true);
    setAnswer(undefined);
    try {
      const r = await api<FindAnswer>("/api/travel/places/find", { method: "POST", body });
      setAnswer(r);
      setTicked(new Set(r.places.flatMap((p, i) => (p.sure ? [i] : []))));
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  /** A screenshot goes to the installed local vision model on the computer. */
  const picture = (file: File | undefined) => {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) return void toast(L("התמונה גדולה מדי (עד 10MB).", "The picture is too big (10 MB at most)."));
    const reader = new FileReader();
    reader.onload = () => void find({ image: { data: String(reader.result).split(",")[1] ?? "", mimeType: file.type } });
    reader.onerror = () => toast(L("לא הצלחנו לקרוא את התמונה.", "The picture could not be read."));
    reader.readAsDataURL(file);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (text.trim()) void find({ text });
  };
  const save = async () => {
    if (!answer) return;
    try {
      const r = await api<{ added: unknown[] }>("/api/travel/places", { method: "POST", body: { places: toSave(answer.places, ticked, answer.source) } });
      toast(L(`נשמרו ${r.added.length} מקומות.`, `Saved ${r.added.length} place(s).`));
      setAnswer(undefined);
      setText("");
      load();
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const remove = (id: string) => void api(`/api/travel/places/${encodeURIComponent(id)}`, { method: "DELETE" }).then(load, (e: Error) => toast(e.message));
  const toggle = (i: number) => setTicked((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; });
  return (
    <div className="travel-form places">
      <form className="travel-form" onSubmit={submit}>
        <label className="travel-field wide"><span>{L("קישור, כיתוב או טקסט", "A link, a caption or text")}</span><textarea dir="auto" rows={4} value={text} onChange={(e) => setText(e.target.value)} /></label>
        <p className="muted small">{L("הטקסט נקרא רק על ידי המודל המקומי, ושום דבר לא נשמר בלי שתסמנו.", "The text is read only by the local model, and nothing is saved unless you tick it.")}</p>
        <Button type="submit" variant="primary" className="travel-go" disabled={busy || !text.trim()}>{busy ? L("מחפש…", "Searching…") : `📍 ${L("מצא מקומות", "Find places")}`}</Button>
        <label className="travel-field wide"><span>{L("או צילום מסך של הפוסט", "Or a screenshot of the post")}</span><input type="file" accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(e) => { picture(e.target.files?.[0]); e.target.value = ""; }} /></label>
      </form>
      {answer && answer.status !== "ok" && <p className="travel-err small" role="status">{STATUS_TEXT[answer.status]()}</p>}
      {answer?.status === "ok" && (
        <div className="places-found" role="group" aria-label={L("מקומות שנמצאו", "Places found")}>
          {answer.places.map((p, i) => (
            <label key={i} className="places-row">
              <input type="checkbox" checked={ticked.has(i)} onChange={() => toggle(i)} />
              <span dir="auto"><b><bdi>{p.name}</bdi></b> <span className="small muted">{[kindText(p.kind), p.city, p.country].filter(Boolean).join(" · ")}{p.sure ? "" : ` · ${L("לא בטוח, בדקו", "not sure, check")}`}</span></span>
            </label>
          ))}
          <Button variant="primary" className="travel-go" disabled={!ticked.size} onClick={() => void save()}>{L("שמור מסומנים", "Save ticked")} ({ticked.size})</Button>
        </div>
      )}
      <h2 className="places-title">{L("מקומות ששמרתי", "Saved places")}</h2>
      {places && !places.length && <p className="muted small">{L("עוד לא שמרתם מקומות.", "No places saved yet.")}</p>}
      {groupPlaces(places ?? []).map((c) => (
        <section key={c.country} className="places-country">
          <h3><bdi>{c.country || L("מדינה לא ידועה", "Unknown country")}</bdi></h3>
          {c.cities.map((city) => (
            <div key={city.city}>
              <h4><bdi>{city.city || L("עיר לא ידועה", "Unknown city")}</bdi></h4>
              {city.kinds.map((k) => (
                <div key={k.kind}>
                  <span className="small muted">{kindText(k.kind)}</span>
                  {k.places.map((p) => (
                    <div key={p.id} className="places-row">
                      <b className="fl-grow" dir="auto"><bdi>{p.name}</bdi></b>
                      <Button type="button" onClick={() => openPage(mapsUrl(p))}>{L("פתח במפות", "Open in Maps")}</Button>
                      <Button type="button" className="danger" onClick={() => (sure === p.id ? remove(p.id) : setSure(p.id))}>{sure === p.id ? L("בטוח? מחיקה", "Sure? Delete") : L("מחיקה", "Delete")}</Button>
                    </div>
                  ))}
                </div>
              ))}
            </div>
          ))}
        </section>
      ))}
    </div>
  );
}
