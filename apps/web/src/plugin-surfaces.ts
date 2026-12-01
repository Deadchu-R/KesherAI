/**
 * Plugin surfaces: a plugin's manifest block `ui.surfaces` (packages/plugin-sdk) turned into chat surfaces, so a
 * plugin's view of its items opens in the chat like the built-in ones (card → side panel → full screen) in the same
 * sandboxed frame its pages use. Pure (no React, no network): surfaces.ts registers what this returns.
 */
import type { ChatSurface, SurfaceItem, SurfacePhone } from "./surfaces";

/** One `ui.surfaces` entry as `/api/plugins/ui` reports it (with the plugin that declared it). */
export interface PluginSurfaceDecl {
  pluginId: string;
  id: string;
  title: { he: string; en: string };
  kinds: string[];
  fileTypes: string[];
  card?: string;
  panel: string;
  phone: SurfacePhone;
  uses?: string[];
}

/** Address of one item of a plugin surface: `#/s/<plugin>/<surface>/<item>` (what a tool step or `open_in_chat` names). */
const ADDRESS = /#\/s\/([a-z0-9-]{1,60})\/([a-z0-9-]{1,60})\/([\w-](?:[\w.-]{0,78}[\w-])?)(?![\w-])/g;

/**
 * The id a plugin surface has in the registry (the plugin's id keeps two plugins' "note" surfaces apart).
 *
 * @param pluginId - The plugin; `id` - the surface's own id in its manifest.
 * @returns `<plugin>:<surface>`, which no built-in surface id contains.
 */
export const pluginSurfaceId = (pluginId: string, id: string): string => `${pluginId}:${id}`;

/**
 * The address that opens an item in a plugin surface.
 *
 * @param pluginId - The plugin; `surface` - the surface's own id; `item` - the item's id.
 * @returns `#/s/<plugin>/<surface>/<item>`.
 */
export const pluginItemAddress = (pluginId: string, surface: string, item: string): string => `#/s/${pluginId}/${surface}/${item}`;

/** Where a card's "live or static" choice is kept (per surface, on this device). */
const cardLiveKey = (surface: string): string => `kesher.pluginCardLive:${surface}`;

/**
 * Whether a plugin surface's message cards run live (their page is loaded and works) or are shown static (a plain
 * placeholder with the item's name and a "Show live" button: no frame, so a long chat with many cards stays light).
 * Live is the default.
 *
 * @param store - localStorage (or a stand-in).
 * @param surface - The surface's registry id.
 */
export function readCardLive(store: Pick<Storage, "getItem">, surface: string): boolean {
  try {
    return store.getItem(cardLiveKey(surface)) !== "static";
  } catch {
    return true;
  }
}

/**
 * Keeps the live/static choice of a surface's cards (live is the default, so only "static" is written).
 *
 * @param store - localStorage (or a stand-in).
 * @param surface - The surface's registry id.
 * @param live - The choice.
 */
export function writeCardLive(store: Pick<Storage, "setItem" | "removeItem">, surface: string, live: boolean): void {
  try {
    if (live) store.removeItem(cardLiveKey(surface));
    else store.setItem(cardLiveKey(surface), "static");
  } catch {
    // only this device
  }
}

/**
 * The message a plugin page's "ask" sends to the chat about its item.
 *
 * @param p - `surface`: its title; `id`: the item; `selection` and `instruction`: what the page sent; `he`: Hebrew.
 * @returns The message text (the page's text is capped at 4,000 characters).
 */
export function pluginAskMessage(p: { surface: string; title?: string; id: string; selection: string; instruction: string; he: boolean }): string {
  const sel = p.selection.slice(0, 4000);
  const name = p.title || p.id;
  return p.he ? `על ${p.surface} "${name}" (${p.id}):\n"${sel}"\n\n${p.instruction}` : `About the ${p.surface} "${name}" (${p.id}):\n"${sel}"\n\n${p.instruction}`;
}

/** What a plugin surface's page tells the chat about itself: its selection (empty: none) or that it saved. */
export type SurfaceFrameEvent = { type: "selection"; text: string } | { type: "saved"; label: string };

/**
 * Checks a page's `surface.selection` / `surface.saved` call (the page is untrusted): the selection is capped at
 * 4,000 characters, the saved label (e.g. "v3") at 40 and kept to one line.
 *
 * @param method - The bridge method.
 * @param p - What the page sent.
 * @returns The event, or undefined for another method.
 */
export function surfaceFrameEvent(method: string, p: Record<string, unknown>): SurfaceFrameEvent | undefined {
  if (method === "surface.selection") return { type: "selection", text: String(p.text ?? "").slice(0, 4000) };
  if (method === "surface.saved") return { type: "saved", label: String(p.label ?? "").replace(/\s+/g, " ").trim().slice(0, 40) };
  return undefined;
}

/**
 * The chat surface of one plugin declaration. Its `fromResult` takes any tool step whose result names an item of THIS
 * surface by address (a plugin cannot open an item in another plugin's surface); a card exists only when the plugin
 * declared one. The panel and card are the generic sandboxed frames (chat/PluginSurface.tsx), loaded on first use.
 *
 * @param d - The declaration.
 * @returns The surface (not tied to a part: it exists while its plugin is active).
 */
export function pluginSurface(d: PluginSurfaceDecl): ChatSurface {
  const id = pluginSurfaceId(d.pluginId, d.id);
  return {
    id,
    title: d.title,
    kinds: d.kinds,
    ...(d.fileTypes.length ? { fileTypes: new RegExp(`\\.(${d.fileTypes.join("|")})$`, "i") } : {}),
    fromResult: (_tool, ok, output): Omit<SurfaceItem, "surface"> | undefined => {
      if (!ok) return undefined;
      for (const m of output.matchAll(ADDRESS)) if (m[1] === d.pluginId && m[2] === d.id) return { kind: d.kinds[0] ?? "", id: m[3]! };
      return undefined;
    },
    ...(d.card ? { card: () => import("./chat/PluginSurface").then((m) => ({ default: m.PluginItemCard })) } : {}),
    panel: () => import("./chat/PluginSurface").then((m) => ({ default: m.PluginItemPanel })),
    panelClass: "plugin-surface",
    tools: [],
    phone: d.phone,
    versions: "none",
  };
}
