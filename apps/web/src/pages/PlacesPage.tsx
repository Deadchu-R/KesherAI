import { useState } from "react";
import { getLocale } from "../i18n";
import { matches, mergePlaces, nearby, place, type Place } from "../places";
import { openRegion, type Region } from "../regionalTiles";
import { RegionMap } from "./RegionMap";
import "./places.css";

const L = (he: string, en: string) => getLocale() === "he" ? he : en;
const storage = "kesher.places.v1";
function load(): Place[] | null {
  try { return JSON.parse(localStorage.getItem(storage) ?? "[]").map(place); }
  catch { return null; }
}

/** Personal map shared by the standalone page and the chat panel. */
export default function PlacesPage() {
  const [saved, setSaved] = useState(load);
  const pins = saved ?? [];
  const [region, setRegion] = useState<Region>();
  const [tag, setTag] = useState("");
  const [status, setStatus] = useState("");
  const [focus, setFocus] = useState<Place>();
  const [queue, enqueue] = useState<Place[]>([]);
  const [error, report] = useState("");
  const [edit, setEdit] = useState<Place>();
  const [pending] = queue;
  const candidates = pending ? pins.filter(p => nearby(p, pending)) : [];
  const visible = pins.filter(p => matches(p, tag, status));
  const tried = L("ביקרתי", "Tried"), fresh = L("רוצה לנסות", "To try");
  const why = L("למה שמרתי", "Why saved");
  const describe = (p: Place) => <div dir="auto"><strong>{p.name}</strong> · {p.lat}, {p.lon}
    <div>{p.tried ? tried : fresh} · {p.tags.join(" · ")}</div>
    {p.note && <p style={{ whiteSpace: "pre-wrap" }}>{p.note}</p>}</div>;

  function save(next: Place[]) {
    try {
      if (!saved || JSON.stringify(load()) !== JSON.stringify(saved)) throw new Error("Changed");
      localStorage.setItem(storage, JSON.stringify(next));
      setSaved(next);
      report("");
      return true;
    } catch {
      report(L("השמירה נכשלה. בדקו מקום פנוי ורעננו.", "Save failed. Check storage and reload to see other changes."));
      return false;
    }
  }
  function accept(old?: Place) {
    if (!pending) return;
    const result = old ? mergePlaces(old, pending) : pending;
    if (save(old ? pins.map(p => p === old ? result : p) : [...pins, result])) {
      enqueue(queue.slice(1));
      setFocus(result);
      setStatus("");
      setTag("");
    }
  }
  return <section className="places-page">
    <h2>{L("המקומות שלי", "My places")}</h2>
    <p>{L("המקומות נשמרים בדפדפן הזה. בחרו מפה מקומית בכל פתיחה.", "Pins stay in this browser. Choose a local region each time you open the page.")}</p>
    <label>{L("מפה אזורית", "Regional map")} · PMTiles
      <input type="file" accept=".pmtiles" onChange={async e => {
        const file = e.target.files?.[0];
        if (!file) return;
        try { setRegion(await openRegion(file)); setFocus(undefined); report(""); }
        catch { setRegion(undefined); report(L("נדרש קובץ וקטורי תקין", "Expected a vector archive") + " · PMTiles v3"); }
      }} />
    </label>
    <div className="places-row">
      <select aria-label={L("תגית", "Tag")} value={tag} onChange={e => setTag(e.target.value)}>
        <option value="">{L("כל התגיות", "All tags")}</option>
        {[...new Set(pins.flatMap(p => p.tags.map(t => t.toLowerCase())))].sort().map(t => <option key={t}>{t}</option>)}
      </select>
      <select aria-label={L("מצב", "Status")} value={status} onChange={e => setStatus(e.target.value)}>
        <option value="">{L("כל המקומות", "All places")}</option>
        <option value="new">{fresh}</option><option value="tried">{tried}</option>
      </select>
      <span>{visible.length} / {pins.length}</span>
    </div>
    <RegionMap key={JSON.stringify([focus, region?.lon, region?.lat, region?.zoom])} region={region}
      pins={visible} focus={focus} select={setFocus} />
    {focus && <button onClick={() => setFocus(undefined)}>{L("חזרה לאזור", "Region overview")}</button>}
    {focus && visible.includes(focus) && <strong>{focus.name}</strong>}
    {(!saved || error) && <p role="alert">{error || L("לא ניתן לטעון מקומות", "Could not load saved places")}</p>}
    {pending ? <article>
      <h3>{L("בדיקת מקום", "Review place")} · {queue.length}</h3>
      {describe(pending)}
      {candidates.map((p, i) => <article key={i}>{describe(p)}
        <button onClick={() => accept(p)}>{L("מיזוג למקום שמור זה", "Merge into this saved place")}</button>
      </article>)}
      <div className="places-row">
        <button onClick={() => accept()}>{candidates.length ? L("שמירה בנפרד", "Keep separate") : L("שמירה", "Save")}</button>
        <button onClick={() => enqueue(queue.slice(1))}>{L("דילוג", "Skip")}</button>
        <button onClick={() => enqueue([])}>{L("ביטול", "Cancel")}</button>
      </div>
    </article> : <>
      <details open={!!edit || !pins.length} key={edit ? pins.indexOf(edit) : -1}>
        <summary>{edit ? L("עריכה", "Edit place") : L("הוספת מקום", "Add place")}</summary>
        <form onSubmit={e => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          const field = (k: string) => String(data.get(k) ?? "");
          const p = place({ name: field("name"), lat: Number(field("lat")), lon: Number(field("lon")),
            tags: field("tags").split(","), tried: data.has("tried"), note: field("note") });
          if (edit) {
            if (save(pins.map(v => v === edit ? p : v))) { setEdit(undefined); setFocus(p); setTag(""); setStatus(""); }
          } else enqueue([p]);
        }}>
          <label>{L("שם", "Name")}<input required pattern=".*\\S.*" name="name" defaultValue={edit?.name} /></label>
          <div className="places-row">
            <label>{L("קו רוחב", "Latitude")}<input name="lat" type="number" min="-90" max="90" step="any" required defaultValue={edit?.lat} /></label>
            <label>{L("קו אורך", "Longitude")}<input name="lon" type="number" min="-180" max="180" step="any" required defaultValue={edit?.lon} /></label>
          </div>
          <label>{L("תגיות עם פסיקים", "Tags separated by commas")}<input name="tags" defaultValue={edit?.tags.join(", ")} /></label>
          <label>{why}<textarea name="note" defaultValue={edit?.note} /></label>
          <label><input name="tried" type="checkbox" defaultChecked={edit?.tried} /> {tried}</label>
          <button>{edit ? L("שמירה", "Save") : L("בדיקה", "Review")}</button>
          {edit && <button type="button" onClick={() => setEdit(undefined)}>{L("ביטול", "Cancel")}</button>}
        </form>
      </details>
      {!edit && <label>{L("ייבוא מקומות", "Import places")} · JSON
        <input type="file" accept=".json" onChange={async e => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          try {
            const items = JSON.parse(await file.text());
            enqueue((Array.isArray(items) ? items : [items]).map(place));
            report("");
          } catch { report(L("קובץ לא תקין", "Invalid file") + " · name, lat, lon, tags[], tried, note"); }
        }} />
      </label>}
    </>}
    {visible.map((p, i) => <article key={i}>
      <button onClick={() => setFocus(p)}>◎ {i + 1}</button>
      {describe(p)}
      <div className="places-row">
        <button disabled={!!pending || !!edit} onClick={() => {
          const updated = { ...p, tried: !p.tried };
          if (save(pins.map(v => v === p ? updated : v)) && focus === p) setFocus(updated);
        }}>{p.tried ? fresh : tried}</button>
        <button disabled={!!pending} onClick={e => {
          setEdit(p);
          e.currentTarget.closest("section")?.querySelector("details")?.scrollIntoView();
        }}>{L("עריכה", "Edit")}</button>
      </div>
    </article>)}
  </section>;
}
