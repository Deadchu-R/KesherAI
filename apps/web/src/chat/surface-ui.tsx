import { lazy, Suspense, useEffect, useMemo, useSyncExternalStore, type ComponentType, type LazyExoticComponent } from "react";
import { openSurface } from "../ArtifactPanel";
import { getLocale, he$ } from "../i18n";
import { toast } from "../library";
import { useParts } from "../parts";
import { offerPart, usePluginUi } from "../plugins";
import { BUILT_IN, buildSurfaces, findSurface, loadSurfaceReaders, onSurfaceReaders, openTarget, surfaceReadersReady, type ChatSurface, type SurfaceCardProps, type SurfaceItem } from "../surfaces";
import { Card } from "../ui/Look";
import { Button } from "../ui/Button";

/*
 * The chat's side of the surfaces (surfaces.ts): the registry built from what is installed, a surface's card in the
 * message, and "Open in chat" for a file (with the install offer when its part is off). Works the same over remote:
 * the parts and plugin pages come from the server, and the panel is full screen on the phone.
 */

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/**
 * @returns The registered surfaces: built from `/api/parts` and `/api/plugins/ui`; re-renders when they change, and
 *   once the surfaces' readers (surface-readers.ts) have loaded. Their load starts when a chat first shows (alongside
 *   its messages, not before the first paint), so the cards of its tool steps show as before. The list is memoised on
 *   the parts, the plugin pages and surfaces, so the same array comes back until one of them changes.
 */
export function useSurfaces(): ChatSurface[] {
  const { parts } = useParts();
  const { pages, surfaces } = usePluginUi();
  const ready = useSyncExternalStore(onSurfaceReaders, surfaceReadersReady);
  useEffect(() => {
    void loadSurfaceReaders().catch(() => undefined);
  }, []);
  // Every file card calls this on every render: build the list again only when what is installed changed (or the
  // readers arrived), not per render of each card.
  return useMemo(() => buildSurfaces(BUILT_IN, { parts, pluginPages: pages, pluginSurfaces: surfaces }), [parts, pages, surfaces, ready]);
}

const cards = new Map<string, LazyExoticComponent<ComponentType<SurfaceCardProps>>>();
const narrow = () => matchMedia("(max-width: 1099px)").matches;

/**
 * A surface's card in the message: its own lazy card when it has one (documents, sheets, decks), else a plain card
 * with the item's name and Open. A card that first shows while the model works opens the panel on a wide screen.
 *
 * @param props - `item` (with its surface and chat), `live`: the model is still working.
 */
export function SurfaceCard({ item, live = false, onCloud, cloudName }: { item: SurfaceItem; live?: boolean; onCloud?: () => void; cloudName?: string }) {
  const s = findSurface(item.surface);
  if (s?.card) {
    if (!cards.has(s.id)) cards.set(s.id, lazy(s.card));
    const Card = cards.get(s.id)!;
    return <Suspense fallback={null}><Card item={item} {...(item.ver ? { ver: item.ver } : {})} live={live} {...(onCloud ? { onCloud } : {})} {...(cloudName ? { cloudName } : {})} /></Suspense>;
  }
  return <PlainCard item={item} live={live} name={s ? L(s.title.he, s.title.en) : ""} />;
}

/** The card of a surface without its own: name, kind and Open. */
function PlainCard({ item, live, name }: { item: SurfaceItem; live: boolean; name: string }) {
  useEffect(() => {
    if (live && !narrow()) openSurface(item);
    // Only when the card first shows: closing the panel must not open it again.
  }, []);
  const title = item.title || item.path?.split("/").pop() || item.id;
  return (
    <Card as="button" variant="bare" type="button" className="item-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${title}`}>
      <span className="item-card-text">
        <strong dir="auto">{title}</strong>
        <small className="muted">{name}{item.ver ? ` · v${item.ver}` : ""}</small>
      </span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </Card>
  );
}

/**
 * "Open in chat" for a chat file: opens it in the surface for its type in the side panel (full screen on the phone).
 * When the tool that opens it is off, the same chip offers to install it first and then opens. Nothing shows for a
 * type no tool opens.
 *
 * @param props.convId - The chat whose folder holds the file.
 * @param props.name - The file's name (its type picks the surface).
 * @param props.path - The file's path in the chat's folder, or `resolve` to get it on tap (an asset copied in first).
 * @param props.auto - Open once when first shown (the agent's `open_in_chat` while it works, on a wide screen).
 */
export function OpenInChat({ convId, name, path, resolve, auto = false }: { convId: string; name: string; path?: string; resolve?: () => Promise<string>; auto?: boolean }) {
  const list = useSurfaces();
  const target = openTarget(BUILT_IN, list, name);
  const open = async () => {
    if (!target) return;
    try {
      if ("install" in target && !(await offerPart(target.install, L("פתיחה בצ'אט", "Open in chat")))) return;
      const p = path ?? (await resolve?.());
      if (!p) return;
      openSurface({ surface: target.surface.id, kind: target.surface.kinds[0] ?? "", id: p, path: p, convId, title: name });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  useEffect(() => {
    if (auto && target && !("install" in target) && !narrow()) void open();
  }, []);
  if (!target) return null;
  const tool = L(target.surface.title.he, target.surface.title.en);
  return "install" in target ? (
    <Button className="chip-text" title={L(`צריך להתקין את ${tool}`, `Needs ${tool} installed`)} onClick={() => void open()}>📦 {L("התקנה ופתיחה בצ'אט", "Install and open in chat")}</Button>
  ) : (
    <Button className="chip-text" title={tool} onClick={() => void open()}>▣ {L("פתיחה בצ'אט", "Open in chat")}</Button>
  );
}

/**
 * The card of a file the agent opened with `open_in_chat`: its name and "Open in chat" (or the install offer).
 *
 * @param props - The chat, the file's path and `live`: the model is still working (opens it once on a wide screen).
 */
export function SurfaceOpenCard({ convId, path, live = false }: { convId: string; path: string; live?: boolean }) {
  const name = path.split("/").pop() ?? path;
  // A video or a sound shows its own card (poster or waveform, play right there) when its surface has one.
  const own = BUILT_IN.find((s) => s.card && s.fileTypes?.test(name));
  if (own) return <SurfaceCard item={{ surface: own.id, kind: own.kinds[0] ?? "", id: path, path, convId, title: name }} live={live} />;
  return (
    <Card variant="bare" className="item-card surface-open-card">
      <span className="item-card-text">
        <strong dir="ltr">{name}</strong>
        <small className="muted" dir="ltr">{path}</small>
      </span>
      <OpenInChat convId={convId} name={name} path={path} auto={live} />
    </Card>
  );
}
