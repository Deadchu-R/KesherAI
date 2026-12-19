import { useEffect, useState } from "react";
import { refreshParts } from "./parts";
import { api } from "./api";
import type { PluginSurfaceDecl } from "./plugin-surfaces";
import { requestInstall } from "./InstallWindow";

export type { GuestSceneInput, SurfaceFrameItem } from "./plugin-frame";


/**
 * Each editor is a part of its own (asked 2026-11-18): when one editor needs another (the video editor's sound into the
 * sound editor), the other may be off. This shows the Install window (what it is, its size and where it is saved),
 * installs it on the computer (from the phone too) and waits for the plugin to load, so the caller can go on with the
 * same action.
 *
 * @param part - The part's id (packages/shared/src/parts.ts; an editor's id is its plugin id).
 * @param why - What she was doing, for the window.
 * @returns Whether it is on now.
 */
export async function offerPart(part: string, why: string): Promise<boolean> {
  const parts = await refreshParts();
  const it = parts.find((x) => x.id === part);
  if (!it) return false;
  if (it.on) return true;
  if (!(await requestInstall(part, why))) return false;
  await refreshParts();
  for (let i = 0; i < 20; i++) {
    await refreshPluginUi();
    if (!it.plugin || cache.pages.some((pg) => pg.pluginId === it.plugin)) return true;
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}


/** What active plugins add to the interface (from `/api/plugins/ui`). */
export interface PluginUi {
  pages: Array<{ pluginId: string; id: string; title: string; icon?: string; file: string; layout?: "page" | "app"; uses?: string[] }>;
  panels: Array<{ pluginId: string; id: string; title: string; file: string; uses?: string[] }>;
  /** The plugins' `ui.surfaces` (plugin-surfaces.ts). */
  surfaces: PluginSurfaceDecl[];
  styles: Array<{ pluginId: string; file: string }>;
  composerActions: Array<{ pluginId: string; id: string; label: string; prompt: string }>;
  /** The key in plugin pages' addresses: it opens only plugins' files (never the app's token). */
  filesKey?: string;
}

const EMPTY: PluginUi = { pages: [], panels: [], surfaces: [], styles: [], composerActions: [] };
let cache: PluginUi = EMPTY;
const listeners = new Set<() => void>();

/** Reloads what plugins add (after installing, enabling or removing one). */
export async function refreshPluginUi(): Promise<void> {
  cache = await api<PluginUi>("/api/plugins/ui").catch(() => EMPTY);
  listeners.forEach((l) => l());
}
let loaded = false;

/** @returns What active plugins add to the interface; re-renders when it changes. */
export function usePluginUi(): PluginUi {
  const [, tick] = useState(0);
  useEffect(() => {
    const l = () => tick((n) => n + 1);
    listeners.add(l);
    if (!loaded) {
      loaded = true;
      void refreshPluginUi();
    }
    return () => {
      listeners.delete(l);
    };
  }, []);
  return cache;
}

/**
 * URL of a plugin's file. The token is a path segment so the page's own
 * relative links (scripts, styles, images) keep it inside a sandboxed frame.
 *
 * @param pluginId - Plugin.
 * @param file - Path inside the plugin folder.
 * @returns The URL.
 */
export function pluginFileUrl(pluginId: string, file: string, filesKey?: string): string {
  const token = filesKey || cache.filesKey || "local";
  return `/api/plugin-files/${encodeURIComponent(token)}/${pluginId}/${file.split("/").map(encodeURIComponent).join("/")}`;
}

/** Adds every plugin stylesheet (themes, visual mods) to the page. */
export function PluginStyles() {
  const { styles } = usePluginUi();
  return (
    <>
      {styles.map((st) => (
        <link key={`${st.pluginId}/${st.file}`} rel="stylesheet" href={pluginFileUrl(st.pluginId, st.file)} data-plugin={st.pluginId} />
      ))}
    </>
  );
}
