import { useCallback, useState } from "react";
import { api } from "../api";
import { closePanel, openSurface } from "../ArtifactPanel";
import { EDITOR_NAMES, isEditor } from "../editor-handoff";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { pageInput } from "../page-input";
import { usePluginUi } from "../plugins";
import { PluginFrame } from "../pages/conversation/lazyParts";
import type { SurfaceCardProps, SurfacePanelProps } from "../surfaces";
import { pluginAskMessage, pluginSurfaceId, readCardLive, writeCardLive, type SurfaceFrameEvent } from "../plugin-surfaces";
import { Button } from "../ui/Button";
import { Card } from "../ui/Look";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * An editor plugin's page in the chat's side panel, on a chat file (surfaces.ts editor surfaces): the same sandboxed
 * frame and bridge as its own page, with the panel's bar (back to chat, full page, full screen, close). On the phone
 * the panel is full screen. Loaded only when such a file is first opened, so an editor that is off adds nothing.
 *
 * @param props - `item`: the surface (the editor's plugin id) and the chat file; `full`/`onFull`: full screen.
 */
export function PluginSurface({ item, full, onFull }: SurfacePanelProps) {
  const { pages } = usePluginUi();
  const page = pages.find((p) => p.pluginId === item.surface);
  const name = item.path?.split("/").pop() ?? item.id;
  const query = `c=${encodeURIComponent(item.convId ?? "")}&f=${encodeURIComponent(item.path ?? "")}`;
  const input = page ? pageInput(query, page.uses) : undefined;
  const editor = isEditor(item.surface) ? EDITOR_NAMES[item.surface] : undefined;
  return (
    <>
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">{name}</strong>
        {editor && <span className="muted small artifact-wide-only">{L(editor.he, editor.en)}</span>}
        {page && <Button className="ghost" title={L("פתיחה בעמוד מלא", "Open full page")} aria-label={L("פתיחה בעמוד מלא", "Open full page")} onClick={() => { location.hash = `#/p/${page.pluginId}/${page.id}?${query}`; }}>↗</Button>}
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      {page && input ? (
        <div className="plugin-surface-body">
          <PluginFrame key={`${page.pluginId}:${item.path}`} pluginId={page.pluginId} file={page.file} title={page.title} conversationId={input.conversationId} uses={page.uses ?? []} input={input} />
        </div>
      ) : (
        <p className="muted small plugin-surface-body" role="status">{page ? L("הקובץ הזה לא נפתח בעורך הזה.", "This editor does not open this file.") : L("העורך עוד לא נטען…", "The editor is not loaded yet…")}</p>
      )}
    </>
  );
}

/** The declaration of the plugin surface an item belongs to (its id is `<plugin>:<surface>`), once its plugin is loaded. */
function usePluginDecl(surface: string) {
  const { surfaces } = usePluginUi();
  return surfaces.find((d) => pluginSurfaceId(d.pluginId, d.id) === surface);
}

/**
 * A plugin's own surface (manifest `ui.surfaces`) in the side panel: its `panel` page in the same sandboxed frame as
 * its pages, given the item through `surface.item`. On the phone the panel is full screen; a surface that declared
 * `open-on-pc` shows a note there instead of the page. When the page reports a selection (`surface.selection`) an ask
 * bar appears under it ("Ask about the selection", sent to this chat); `surface.saved` shows "Saved" in the bar.
 *
 * @param props - `item`: the surface (`<plugin>:<surface>`) and the item's id and chat; `full`/`onFull`: full screen.
 */
export function PluginItemPanel({ item, full, onFull }: SurfacePanelProps) {
  const d = usePluginDecl(item.surface);
  const name = item.title || item.id;
  const phoneOnly = typeof matchMedia === "function" && matchMedia("(max-width: 1099px)").matches && d?.phone === "open-on-pc";
  const [selection, setSelection] = useState("");
  const [saved, setSaved] = useState<{ label: string; at: Date } | null>(null);
  const [question, setQuestion] = useState("");
  const [sending, setSending] = useState(false);
  // Stable: the frame's bridge keeps the first one it was given.
  const onEvent = useCallback((e: SurfaceFrameEvent) => {
    if (e.type === "selection") setSelection(e.text);
    else setSaved({ label: e.label, at: new Date() });
  }, []);
  const ask = () => {
    if (!d || !item.convId || !question.trim()) return;
    setSending(true);
    const text = pluginAskMessage({ surface: L(d.title.he, d.title.en), ...(item.title ? { title: item.title } : {}), id: item.id, selection, instruction: question.trim(), he: getLocale() === "he" });
    void api(`/api/conversations/${encodeURIComponent(item.convId)}/messages`, { method: "POST", body: { text } }).then(
      () => { setQuestion(""); toast(L("נשלח לצ'אט", "Sent to the chat")); },
      (e: Error) => toast(e.message),
    ).finally(() => setSending(false));
  };
  return (
    <>
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">{name}</strong>
        {d && <span className="muted small artifact-wide-only">{L(d.title.he, d.title.en)}</span>}
        {saved && <span className="muted small plugin-saved" role="status" title={saved.at.toLocaleTimeString()}>✓ {L("נשמר", "Saved")}{saved.label ? ` · ${saved.label}` : ""}</span>}
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      {d && !phoneOnly ? (
        <div className="plugin-surface-body">
          <PluginFrame key={`${item.surface}:${item.id}`} pluginId={d.pluginId} file={d.panel} title={name} {...(item.convId ? { conversationId: item.convId } : {})} uses={d.uses ?? []} surfaceItem={{ id: item.id, ...(item.title ? { title: item.title } : {}), surfaceTitle: L(d.title.he, d.title.en), phone: d.phone, onEvent }} />
          {selection.trim() && item.convId && (
            <form className="plugin-ask-bar" onSubmit={(e) => { e.preventDefault(); ask(); }}>
              <span className="muted small plugin-ask-sel" dir="auto" title={selection}>“{selection.slice(0, 80)}{selection.length > 80 ? "…" : ""}”</span>
              <input value={question} onChange={(e) => setQuestion(e.target.value)} placeholder={L("לשאול על הבחירה…", "Ask about the selection…")} aria-label={L("לשאול על הבחירה", "Ask about the selection")} dir="auto" maxLength={2000} />
              <Button type="submit" variant="primary" disabled={sending || !question.trim()}>{L("שאל", "Ask")}</Button>
            </form>
          )}
        </div>
      ) : (
        <p className="muted small plugin-surface-body" role="status">{d ? L("אפשר לערוך את זה רק במחשב. פתחו אותו שם מהצ'אט הזה.", "This can only be edited on the PC. Open it there from this chat.") : L("התוסף עוד לא נטען…", "The plugin is not loaded yet…")}</p>
      )}
    </>
  );
}

/**
 * The card of a plugin surface in the message: the plugin's small `card` page (about 90 px) in the sandboxed frame,
 * with an Open button beside it. Only surfaces that declared a `card` come here; the others get the chat's plain card.
 *
 * @param props - `item`: the surface and the item.
 */
export function PluginItemCard({ item }: SurfaceCardProps) {
  const d = usePluginDecl(item.surface);
  const name = item.title || item.id;
  const [live, setLive] = useState(() => readCardLive(localStorage, item.surface));
  const choose = (on: boolean) => {
    writeCardLive(localStorage, item.surface, on);
    setLive(on);
  };
  if (!d?.card) return null;
  return (
    <Card variant="bare" className="item-card plugin-item-card">
      <div className="plugin-card-frame">
        {live ? (
          <PluginFrame pluginId={d.pluginId} file={d.card} title={name} {...(item.convId ? { conversationId: item.convId } : {})} uses={d.uses ?? []} surfaceItem={{ id: item.id, ...(item.title ? { title: item.title } : {}), surfaceTitle: L(d.title.he, d.title.en), phone: d.phone }} />
        ) : (
          <p className="plugin-card-static" dir="auto"><strong>{name}</strong> <span className="muted small">{L(d.title.he, d.title.en)}</span></p>
        )}
      </div>
      <Button className="ghost" aria-pressed={live} title={live ? L("להפסיק להריץ את הכרטיס (קל יותר)", "Stop running the card (lighter)") : L("להריץ את הכרטיס", "Run the card")} aria-label={live ? L("כרטיס חי", "Live card") : L("כרטיס סטטי", "Static card")} onClick={() => choose(!live)}>{live ? "⏸" : "▶"}</Button>
      <button type="button" className="item-card-open" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${name}`}>{L("פתיחה", "Open")} ›</button>
    </Card>
  );
}
