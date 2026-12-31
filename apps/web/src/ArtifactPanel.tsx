import { lazy, Suspense, useEffect, useState } from "react";
import type { PanelItem } from "./doc-items";
import type { SurfaceItem } from "./surfaces";
import type { CanvasItem } from "./chat/canvas-items";
import { noteOpen } from "./surface-timing";

const ArtifactPanelView = lazy(() => import("./ArtifactPanelView").then((m) => ({ default: m.ArtifactPanelView })));

/** Every page block seen, by a short key (the blocks on screen carry it as data-artifact). */
const known = new Map<string, string>();
let versions: string[] = [];
/**
 * Set when "Edit this" in the code adds a version: that version (`at`) is shown under the key of the one before it
 * (`from`), so the Code tab stays mounted and its "Saved · Undo" bar stays on screen.
 */
let accepted: { at: number; from: number } | null = null;
let current = -1;
/** The item open in a surface's panel (a document, sheet, deck, an editor's file…), if any. */
let item: SurfaceItem | null = null;
/** The picture, PBR set or diff open in the panel (the side canvas), if any. */
let media: CanvasItem | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((f) => f());

/** A page block's key (the same text, the same key). */
export function artifactKey(code: string): string {
  let h = 5381;
  for (let i = 0; i < code.length; i++) h = ((h << 5) + h + code.charCodeAt(i)) | 0;
  const key = `a${(h >>> 0).toString(36)}${code.length.toString(36)}`;
  known.set(key, code);
  return key;
}

/** Opens the panel on a page block; its versions are the page blocks of this chat on screen, in order. */
export function openArtifact(code: string): void {
  const keys = [...new Set([...document.querySelectorAll<HTMLElement>("[data-artifact]")].map((e) => e.dataset.artifact!))];
  versions = keys.map((k) => known.get(k)).filter((c): c is string => !!c);
  media = null;
  if (!versions.includes(code)) versions.push(code);
  current = versions.indexOf(code);
  accepted = null;
  item = null;
  changed();
}

/**
 * Opens the panel on a document, sheet or slide deck (a chat card's Open, or a tool's edit while the model works).
 *
 * @param p - The item: its kind, id, the chat it was opened from and its title.
 */
export function openItem(p: PanelItem): void {
  openSurface({ surface: p.kind, ...p });
}

/**
 * Opens the panel on an item of a chat surface (surfaces.ts): a card's Open, a file's "Open in chat", or the agent's
 * `open_in_chat`. On the phone the panel is full screen.
 *
 * @param p - The item and the surface that shows it.
 */
export function openSurface(p: SurfaceItem): void {
  noteOpen(p.surface);
  item = p;
  media = null;
  versions = [];
  accepted = null;
  current = -1;
  changed();
}

/**
 * Opens the side canvas on a picture (zoom, compare, history), a PBR map set (the maps and a lit sphere) or a code
 * diff (its versions in this chat).
 *
 * @param m - What to show, with its versions.
 */
export function openCanvas(m: CanvasItem): void {
  media = m;
  item = null;
  versions = [];
  accepted = null;
  current = -1;
  changed();
}

/**
 * Whether two page addresses are the same page: only the query (`?file=a.ts`) differs. The panel stays open on a
 * change of the query and closes on another page.
 *
 * @param a - The address before; `b` the address now (`location.hash`).
 */
export function sameRoute(a: string, b: string): boolean {
  const path = (h: string) => h.replace(/^#/, "").split("?")[0]!.replace(/\/+$/, "");
  return path(a) === path(b);
}

/** Closes the panel (✕, or "Back to chat" on the phone). */
export function closePanel(): void {
  item = null;
  media = null;
  current = -1;
  changed();
}

/** Whether a code block is a page worth opening live: a whole document, or a snippet with markup and some length. */
export function isArtifact(language: string | undefined, code: string): boolean {
  const lang = (language ?? "").toLowerCase();
  if (lang === "svg") return /<svg[\s>]/i.test(code);
  if (lang !== "html" && lang !== "htm") return false;
  return /<!doctype html|<html[\s>]/i.test(code) || (code.split("\n").length >= 6 && /<(div|canvas|body|script|style|button|svg|main|section)[\s>]/i.test(code));
}

const POLICY = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; form-action 'none'">`;

/** The page as the frame gets it: the content policy first, before anything of the page. */
export function framed(given: string): string {
  // A refresh that would move the frame to another site goes (its address could carry the page's text out).
  const code = given.replace(/<meta[^>]+http-equiv\s*=\s*["']?refresh[^>]*>/gi, "");
  if (/^\s*<svg[\s>]/i.test(code)) return `<!doctype html><html><head>${POLICY}<style>html,body{margin:0;height:100%;display:grid;place-items:center;background:#fff}</style></head><body>${code}</body></html>`;
  if (/<head[^>]*>/i.test(code)) return code.replace(/<head[^>]*>/i, (m) => `${m}${POLICY}`);
  if (/<html[^>]*>/i.test(code)) return code.replace(/<html[^>]*>/i, (m) => `${m}<head>${POLICY}</head>`);
  return `<!doctype html><html><head><meta charset="utf-8">${POLICY}</head><body>${code}</body></html>`;
}

function selectVersion(index: number): void {
  current = index;
  changed();
}

function acceptVersion(next: string): void {
  const from = accepted && accepted.at === current ? accepted.from : current;
  versions.push(next);
  current = versions.length - 1;
  accepted = { at: current, from };
  changed();
}

const active = () => current >= 0 || !!item || !!media;

/** Tracks panel state and loads the panel view when it first opens. */
export function ArtifactPanel() {
  const [, tick] = useState(0);
  const [opened, setOpened] = useState(active);
  useEffect(() => {
    const f = () => {
      if (active()) setOpened(true);
      tick((n) => n + 1);
    };
    listeners.add(f);
    f();
    // Another chat or page: the panel closes. The same page with another query (an editor that writes the file or
    // line it shows into the address, `#/c/x?file=a.ts`) keeps it open.
    let route = location.hash;
    const away = () => {
      const was = route;
      route = location.hash;
      if (sameRoute(was, route)) return;
      versions = [];
      accepted = null;
      current = -1;
      item = null;
      media = null;
      changed();
    };
    addEventListener("hashchange", away);
    return () => {
      listeners.delete(f);
      removeEventListener("hashchange", away);
    };
  }, []);
  useEffect(() => {
    document.body.classList.toggle("artifact-open", active());
  });
  if (!opened && !active()) return null;
  return (
    <Suspense fallback={active() ? <p className="muted small">?</p> : null}>
      <ArtifactPanelView item={item} media={media} versions={versions} current={current} accepted={accepted}
        selectVersion={selectVersion} acceptVersion={acceptVersion} />
    </Suspense>
  );
}
