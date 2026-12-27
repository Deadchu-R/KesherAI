import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, withToken } from "../api";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { askConfirm } from "../ui/askText";
import { dHash, hamming } from "../image-hash";
import { useRowWindow } from "../list-window";
import { ShowMoreRows } from "../ShowMoreRows";
import { filterBankRows, groupBankRows } from "./bank-rows";
import { useScrollRows } from "./scroll-rows";
import "./bank-page.page.css";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";
import { Dialog } from "../ui/Dialog";
import { Select } from "../ui/Select";

const ModelViewer = lazy(() => import("../ModelViewer"));
const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** One file in the bank (packages/core/src/asset-bank.ts). */
export interface BankItem { id: string; kind: Kind; name: string; size: number; createdAt: string; chat?: { id: string; title: string }; prompt?: string; model?: string }
type Kind = "image" | "video" | "audio" | "model";
interface Group { hash: string; items: string[]; bytes: number; looks?: boolean }

/**
 * Renders a batch of media cards in their existing groups, extending it as the user scrolls.
 *
 * @param props.items - Every card in the current view, in display order.
 * @param props.groupOf - Group for each card.
 * @param props.renderGroup - Renders a group heading and the current cards.
 * @param props.resetKey - Changes when the search or filters change.
 */
export function BankRows<T, G>({ items, groupOf, renderGroup, resetKey }: {
  items: readonly T[];
  groupOf: (item: T) => G;
  renderGroup: (group: G, rows: T[]) => ReactNode;
  resetKey?: string;
}) {
  const { rows, hidden, more } = useRowWindow(items, { resetKey });
  const { marker, showMore } = useScrollRows(hidden, more, ".bank-card");
  return (
    <>
      {groupBankRows(rows, groupOf).map(([group, cards]) => renderGroup(group, cards))}
      <div ref={marker} hidden={!hidden}><ShowMoreRows hidden={hidden} onMore={showMore} /></div>
    </>
  );
}

const KINDS: Array<[Kind, string, string, string]> = [["image", "🖼", "תמונות", "Pictures"], ["video", "🎬", "וידאו", "Video"], ["audio", "🎵", "סאונד", "Sound"], ["model", "🧊", "3D", "3D"]];
const icon = (k: Kind) => KINDS.find((x) => x[0] === k)![1];
/** The address of an item's file. */
export const bankFileUrl = (id: string) => withToken(`/api/bank/file?id=${encodeURIComponent(id)}`);
const size = (n: number) => (n > 1024 ** 3 ? `${(n / 1024 ** 3).toFixed(1)}GB` : n > 1024 ** 2 ? `${(n / 1024 ** 2).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
const dayOf = (at: string) => {
  const d = new Date(at);
  const today = new Date();
  const diff = Math.round((new Date(today.toDateString()).getTime() - new Date(d.toDateString()).getTime()) / 86_400_000);
  if (diff === 0) return L("היום", "Today");
  if (diff === 1) return L("אתמול", "Yesterday");
  return d.toLocaleDateString(getLocale() === "he" ? "he-IL" : undefined, { day: "numeric", month: "long", year: "numeric" });
};

/** The editor page for a kind, opened on a chat's file (as "Edit in…" under a chat's file). */
const EDITOR: Record<Kind, string> = { image: "image-editor", video: "video-editor", audio: "sound-editor", model: "model-editor" };
const editorHref = (k: Kind, chatId: string, path: string) => `#/p/${EDITOR[k]}/editor?c=${encodeURIComponent(chatId)}&f=${encodeURIComponent(path)}`;
/** The path in its chat of a bank id `f.<chat>.<path in base64url>`. */
const chatPathOf = (id: string) => {
  const b = id.split(".").slice(2).join(".").replace(/-/g, "+").replace(/_/g, "/");
  try { return new TextDecoder().decode(Uint8Array.from(atob(b + "=".repeat((4 - (b.length % 4)) % 4)), (c) => c.charCodeAt(0))); } catch { return ""; }
};

/** A card's picture: the image itself, a video's first frame, or the kind's icon. */
function Thumb({ it }: { it: BankItem }) {
  if (it.kind === "image") return <img src={bankFileUrl(it.id)} alt="" loading="lazy" />;
  if (it.kind === "video") return <video src={`${bankFileUrl(it.id)}#t=0.1`} preload="metadata" muted playsInline />;
  if (it.kind === "model" && /\.(glb|gltf)$/i.test(it.name)) return <ModelThumb id={it.id} />;
  return <span aria-hidden="true">{icon(it.kind)}</span>;
}

/** A 3D model's still picture, drawn once it is on screen (model-thumb.ts); the icon until then or if it fails. */
function ModelThumb({ id }: { id: string }) {
  const [png, setPng] = useState("");
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    let alive = true;
    const io = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting) return;
      io.disconnect();
      void import("../model-thumb").then((m) => m.modelThumb(bankFileUrl(id))).then((u) => alive && setPng(u), () => undefined);
    });
    io.observe(el);
    return () => { alive = false; io.disconnect(); };
  }, [id]);
  return png ? <img src={png} alt="" /> : <span ref={ref} aria-hidden="true">🧊</span>;
}

/**
 * #/bank: everything the AI made, in every chat (RESEARCH_LOG "Adding files and objects to the editors, and one bank
 * of everything the AI made"). Filter, search, preview, take into a chat, delete, and find duplicates.
 */
export function BankPage() {
  const [items, setItems] = useState<BankItem[] | null>(null);
  const [kind, setKind] = useState<Kind | "">("");
  const [q, setQ] = useState("");
  // Newest first by day, or the biggest first (to free space: Premiere's and Windows' "sort by size").
  const [order, setOrder] = useState<"new" | "big">("new");
  // Age: everything, or only what is older than a week / a month / three months (to clear out, as Midjourney's
  // timeline and Google Photos' "free up space" do).
  const [age, setAge] = useState(0);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [view, setView] = useState<BankItem | null>(null);
  const [dups, setDups] = useState<Group[] | null>(null);
  const [finding, setFinding] = useState(false);
  const [chats, setChats] = useState<Array<{ id: string; title: string; kind: string }>>([]);
  const load = () => void api<{ items: BankItem[] }>("/api/bank").then((r) => setItems(r.items), (e: Error) => toast(e.message));
  useEffect(load, []);
  useEffect(() => void api<Array<{ id: string; title: string; kind: string }>>("/api/conversations").then((r) => setChats(r.filter((c) => c.kind !== "code").slice(0, 40)), () => undefined), []);

  const byId = useMemo(() => new Map((items ?? []).map((i) => [i.id, i])), [items]);
  const shown = useMemo(() => filterBankRows(items ?? [], q, kind, age, order), [items, kind, q, order, age]);
  const duplicateRows = useMemo(() => (dups ?? []).flatMap((group) => group.items.flatMap((id, index) => {
    const item = byId.get(id);
    return item ? [{ group, item, kept: index === 0 }] : [];
  })), [dups, byId]);
  const total = (items ?? []).reduce((t, i) => t + i.size, 0);
  const toggle = (id: string) => setSel((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  const remove = async (ids: string[]) => {
    if (!ids.length) return;
    const names = ids.slice(0, 12).map((id) => `• ${byId.get(id)?.name ?? id}`).join("\n");
    const more = ids.length > 12 ? `\n${L(`ועוד ${ids.length - 12}`, `and ${ids.length - 12} more`)}` : "";
    if (!(await askConfirm(`${L(`למחוק ${ids.length} קבצים לתמיד? הם ייעלמו גם מהצ'אטים שמראים אותם.`, `Delete ${ids.length} files for good? They also disappear from the chats that show them.`)}\n\n${names}${more}`, { yes: L("מחק", "Delete"), danger: true }))) return;
    const r = await api<{ deleted: number }>("/api/bank/delete", { method: "POST", body: { ids } }).catch((e: Error) => (toast(e.message), undefined));
    if (!r) return;
    toast(L(`נמחקו ${r.deleted} קבצים`, `Deleted ${r.deleted} files`));
    setSel(new Set());
    setDups((g) => g && g.map((x) => ({ ...x, items: x.items.filter((i) => !ids.includes(i)) })).filter((x) => x.items.length > 1));
    load();
  };

  const toChat = async (chatId: string) => {
    if (!chatId || !sel.size) return;
    const r = await api<{ paths: string[] }>("/api/bank/copy", { method: "POST", body: { ids: [...sel], conversationId: chatId } }).catch((e: Error) => (toast(e.message), undefined));
    if (!r) return;
    toast(L(`נוספו ${r.paths.length} קבצים לצ'אט (בתיקייה shared)`, `Added ${r.paths.length} files to the chat (in shared)`));
    setSel(new Set());
  };

  // Duplicates: the same bytes from the computer, and pictures that look the same (a 64-bit picture hash, here).
  const findDups = async () => {
    setFinding(true);
    try {
      const same = (await api<{ groups: Group[] }>("/api/bank/duplicates")).groups;
      const inSame = new Set(same.flatMap((g) => g.items.slice(1)));
      const pics = (items ?? []).filter((i) => i.kind === "image" && !inSame.has(i.id)).slice(0, 400).reverse();
      const hashes: Array<[BankItem, bigint]> = [];
      for (const p of pics) {
        const h = await dHash(bankFileUrl(p.id)).catch(() => undefined);
        if (h !== undefined) hashes.push([p, h]);
      }
      const used = new Set<string>();
      const looks: Group[] = [];
      for (let i = 0; i < hashes.length; i++) {
        if (used.has(hashes[i]![0].id)) continue;
        const g = [hashes[i]![0]];
        for (let j = i + 1; j < hashes.length; j++) if (!used.has(hashes[j]![0].id) && hamming(hashes[i]![1], hashes[j]![1]) <= 5) g.push(hashes[j]![0]);
        if (g.length > 1) {
          g.forEach((x) => used.add(x.id));
          looks.push({ hash: `looks-${i}`, items: g.map((x) => x.id), bytes: g.slice(1).reduce((t, x) => t + x.size, 0), looks: true });
        }
      }
      setDups([...same, ...looks]);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setFinding(false);
    }
  };

  /** A generated file (not in any chat) opens in its editor after it is copied into the chosen chat. */
  const editIn = async (it: BankItem, chatId: string) => {
    if (!chatId) return;
    const r = await api<{ paths: string[] }>("/api/bank/copy", { method: "POST", body: { ids: [it.id], conversationId: chatId } }).catch((e: Error) => (toast(e.message), undefined));
    if (r?.paths[0]) location.hash = editorHref(it.kind, chatId, r.paths[0]);
  };
  // Keys (as Google Photos and a file manager): Ctrl+A chooses all shown, Delete deletes the chosen (asking first),
  // Escape closes the preview or clears the choice. Not while typing in the search.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      // The drop-downs (ui/Select) count as typing, and an Escape that closed one is used up.
      if (e.defaultPrevented || el?.closest?.("input, textarea, select, [role=combobox], [contenteditable]") || document.querySelector(".dialog-backdrop")) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" && shown.length) { e.preventDefault(); setSel(new Set(shown.map((i) => i.id))); }
      else if ((e.key === "Delete" || e.key === "Backspace") && sel.size) { e.preventDefault(); void remove([...sel]); }
      else if (e.key === "Escape") { if (view) setView(null); else setSel(new Set()); }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });
  const card = (it: BankItem, note?: string) => (
    <Card variant="bare" key={it.id} className={`bank-card${sel.has(it.id) ? " sel" : ""}`}>
      <button type="button" className="bank-thumb" onClick={() => setView(it)} aria-label={L(`תצוגה של ${it.name}`, `Preview ${it.name}`)}><Thumb it={it} /></button>
      <label className="bank-check"><input type="checkbox" checked={sel.has(it.id)} onChange={() => toggle(it.id)} aria-label={L("בחר", "Select")} /></label>
      <div className="bank-cap">
        <b dir="auto" title={it.prompt ?? it.name}>{it.name}</b>
        <small className="muted" dir="auto">{note ?? `${icon(it.kind)} ${size(it.size)}${it.chat ? ` · ${it.chat.title}` : it.model ? ` · ${it.model.split("/").pop()}` : ""}`}</small>
      </div>
    </Card>
  );

  return (
    <div className="bank">
      <header className="bank-head">
        <h2>🗂 {L("בנק היצירות", "Everything made")}</h2>
        {items && <span className="muted">{L(`${items.length} קבצים · ${size(total)}`, `${items.length} files · ${size(total)}`)}</span>}
        <span className="grow" />
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={L("חיפוש לפי שם, תיאור או צ'אט", "Search by name, words or chat")} aria-label={L("חיפוש", "Search")} />
        <Button type="button" onClick={() => (dups ? setDups(null) : void findDups())} disabled={finding}>{finding ? L("מחפש…", "Finding…") : dups ? L("חזרה לכל הקבצים", "Back to all") : L("⧉ מצא כפילויות", "⧉ Find duplicates")}</Button>
      </header>
      {!dups && (
        <div className="bank-filters" role="group" aria-label={L("סוג", "Kind")}>
          <button type="button" className={`chip-text${kind === "" ? " on" : ""}`} onClick={() => setKind("")}>{L("הכל", "All")}</button>
          {KINDS.map(([k, ic, he, en]) => <button key={k} type="button" className={`chip-text${kind === k ? " on" : ""}`} onClick={() => setKind(k)}>{ic} {L(he, en)} {(items ?? []).filter((i) => i.kind === k).length}</button>)}
          <span className="grow" />
          <Select className="ksel-field" value={age} onChange={(e) => setAge(Number(e.target.value))} aria-label={L("גיל", "Age")}>
            <option value={0}>{L("מכל זמן", "Any time")}</option>
            <option value={7}>{L("ישן משבוע", "Older than a week")}</option>
            <option value={30}>{L("ישן מחודש", "Older than a month")}</option>
            <option value={90}>{L("ישן משלושה חודשים", "Older than 3 months")}</option>
          </Select>
          {shown.length > 0 && <button type="button" onClick={() => setSel(new Set(shown.map((i) => i.id)))}>{L(`בחר את כל ${shown.length} המוצגים`, `Select all ${shown.length} shown`)}</button>}
          <Select className="ksel-field" value={order} onChange={(e) => setOrder(e.target.value as "new" | "big")} aria-label={L("סדר", "Order")}>
            <option value="new">{L("חדש קודם", "Newest first")}</option>
            <option value="big">{L("גדול קודם (לפנות מקום)", "Biggest first (free space)")}</option>
          </Select>
        </div>
      )}
      {!items && <p className="muted">{L("טוען…", "Loading…")}</p>}
      {items && !items.length && <p className="muted">{L("עוד אין כאן כלום. תמונות, סרטונים, שירים ומודלים שהבינה יוצרת בצ'אטים יופיעו כאן.", "Nothing here yet. Pictures, videos, songs and models the AI makes in chats appear here.")}</p>}
      {dups && (
        <div className="stack">
          {!dups.length && <p className="muted">{L("לא נמצאו כפילויות 🎉", "No duplicates found 🎉")}</p>}
          {dups.length > 0 && (
            <div className="row">
              <span className="muted">{L(`${dups.length} קבוצות · אפשר לפנות ${size(dups.reduce((t, g) => t + g.bytes, 0))}`, `${dups.length} groups · ${size(dups.reduce((t, g) => t + g.bytes, 0))} to free`)}</span>
              <span className="grow" />
              <Button type="button" className="danger" onClick={() => void remove(dups.flatMap((g) => g.items.slice(1)))}>{L("🗑 מחק עותקים (הישן נשמר)", "🗑 Delete copies (oldest kept)")}</Button>
            </div>
          )}
          <BankRows
            items={duplicateRows}
            groupOf={(row) => row.group}
            renderGroup={(g, rows) => (
              <Card as="section" variant="card" key={g.hash} className="bank-group">
                <b>{g.looks ? L("נראות אותו דבר", "Look the same") : L("אותו קובץ בדיוק", "The same file")}</b> <span className="muted">· {g.items.length} · {size(g.bytes)}</span>
                <div className="bank-grid">{rows.map(({ item, kept }) => card(item, kept ? L("✔ נשמר (הכי ישן)", "✔ Kept (oldest)") : L("עותק", "Copy")))}</div>
              </Card>
            )}
          />
        </div>
      )}
      {!dups && (
        <BankRows
          items={shown}
          resetKey={JSON.stringify([q, kind, order, age])}
          groupOf={(it) => order === "big" ? L("הכי גדולים קודם", "Biggest first") : dayOf(it.createdAt)}
          renderGroup={(day, rows) => (
            <section key={day}>
              <h3 className="bank-day">{day}</h3>
              <div className="bank-grid">{rows.map((it) => card(it))}</div>
            </section>
          )}
        />
      )}
      {sel.size > 0 && (
        <div className="bank-bar" role="toolbar">
          <b>{L(`${sel.size} נבחרו`, `${sel.size} selected`)}</b>
          <Select className="ksel-field" value="" onChange={(e) => void toChat(e.target.value)} aria-label={L("הוסף לצ'אט", "Add to a chat")}>
            <option value="">{L("➕ הוסף לצ'אט…", "➕ Add to a chat…")}</option>
            {chats.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
          </Select>
          {sel.size === 1 && <a className="button" href={bankFileUrl([...sel][0]!)} download>{L("⬇ הורד", "⬇ Download")}</a>}
          <Button type="button" className="danger" onClick={() => void remove([...sel])}>{L("🗑 מחק", "🗑 Delete")}</Button>
          <Button type="button" onClick={() => setSel(new Set())}>{L("ביטול", "Clear")}</Button>
        </div>
      )}
      {view && (
        <Dialog open bare title={view.name} onClose={() => setView(null)} backdropClassName="bank-view" className="card stack">
            <div className="row"><b dir="auto">{view.name}</b><span className="grow" /><Button type="button" onClick={() => setView(null)} aria-label={L("סגור", "Close")}>✕</Button></div>
            {view.kind === "image" && <img src={bankFileUrl(view.id)} alt={view.prompt ?? view.name} />}
            {view.kind === "video" && <video src={bankFileUrl(view.id)} controls autoPlay playsInline />}
            {view.kind === "audio" && <audio src={bankFileUrl(view.id)} controls autoPlay />}
            {view.kind === "model" && (/\.(glb|gltf)$/i.test(view.name) || view.id.startsWith("a.")
              ? <Suspense fallback={<p className="muted">{L("טוען…", "Loading…")}</p>}><ModelViewer src={bankFileUrl(view.id)} name={view.name} /></Suspense>
              : <p className="muted">{L("מודל 3D. הוסף אותו לצ'אט ופתח בעורך התלת, או הורד.", "A 3D model. Add it to a chat and open it in the 3D editor, or download it.")}</p>)}
            {view.prompt && <p dir="auto" className="muted">“{view.prompt}”</p>}
            <small className="muted">{size(view.size)} · {new Date(view.createdAt).toLocaleString(getLocale() === "he" ? "he-IL" : undefined)}{view.chat ? ` · ${view.chat.title}` : ""}</small>
            <div className="row">
              {view.chat && <a className="button" href={`#/c/${view.chat.id}`}>{L("פתח את הצ'אט", "Open the chat")}</a>}
              {view.chat
                ? <a className="button" href={editorHref(view.kind, view.chat.id, chatPathOf(view.id))}>✎ {L("ערוך בעורך", "Edit in the editor")}</a>
                : <Select className="ksel-field" value="" onChange={(e) => void editIn(view, e.target.value)} aria-label={L("ערוך בעורך, בצ'אט…", "Edit in the editor, in a chat…")}>
                  <option value="">✎ {L("ערוך בעורך, בצ'אט…", "Edit in the editor, in a chat…")}</option>
                  {chats.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
                </Select>}
              <a className="button" href={bankFileUrl(view.id)} download>{L("⬇ הורד", "⬇ Download")}</a>
              <span className="grow" />
              <Button type="button" className="danger" onClick={() => { const id = view.id; setView(null); void remove([id]); }}>{L("🗑 מחק", "🗑 Delete")}</Button>
            </div>
          </Dialog>
      )}
    </div>
  );
}
