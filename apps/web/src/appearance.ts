import { useEffect, useState } from "react";
import { APPEARANCE_FONTS, APPEARANCE_NAV_GROUPS, cleanAppearance, isLight, resolveAppearance, type Appearance, type AppearanceColor } from "@kesher/shared";
import { api, withToken } from "./api";

/**
 * Applies the saved look (Settings → Appearance, or the chat's change_look)
 * on top of the default tokens in styles.css, and keeps it in step: after a
 * change here, after the chat changed it, and when the window comes back.
 */

/** Each font's files, loaded only when that font is picked (they ship with the app). */
const FONT_FILES: Record<string, () => Promise<unknown>> = {
  rubik: () => Promise.all([import("@fontsource/rubik/400.css"), import("@fontsource/rubik/500.css"), import("@fontsource/rubik/600.css")]),
  assistant: () => Promise.all([import("@fontsource/assistant/400.css"), import("@fontsource/assistant/600.css")]),
  "varela-round": () => import("@fontsource/varela-round/400.css"),
  "secular-one": () => import("@fontsource/secular-one/400.css"),
  inter: () => Promise.all([import("@fontsource/inter/400.css"), import("@fontsource/inter/500.css"), import("@fontsource/inter/600.css")]),
};

const CACHE = "kesher.look";

/**
 * The safety guard: in the first cascade layer, so its !important rules beat
 * every look's (looks are in the later "kesher-look" layer and cleaned by
 * cleanCss). Approvals keep the default colours and can never be hidden,
 * faded, moved, covered or relabelled by a look.
 */
const GUARD = `@layer kesher-guard, kesher-look;
@layer kesher-guard {
  [data-guard] {
    --guard-text: oklch(0.94639 0.00133 286.37) !important;
    --guard-ink: oklch(0.18264 0.00202 286.2) !important;
    --guard-accent: oklch(0.74421 0.13296 277.46) !important;
    --guard-raised: oklch(0.28254 0.00726 285.93) !important;
    --guard-approval: oklch(0.22462 0.01283 77.97) !important;
    --bg: var(--guard-ink); --panel: oklch(0.20989 0.0039 286.06); --panel-2: oklch(0.24053 0.00566 285.97); --raised: var(--guard-raised); --text: var(--guard-text); --text-2: oklch(0.82804 0.0069 286.25); --muted: oklch(0.66909 0.01168 286.08);
    --accent: var(--guard-accent); --accent-ink: var(--guard-ink); --accent-soft: oklch(from var(--guard-accent) l c h / 0.13); --border: oklch(1 0 0 / 0.07); --border-strong: oklch(1 0 0 / 0.12);
    visibility: visible !important; opacity: 1 !important; filter: none !important; clip-path: none !important; mask: none !important;
    pointer-events: auto !important; color: var(--guard-text) !important; font-size: 15px !important; z-index: 100000 !important;
  }
  .approval[data-guard] { display: flex !important; flex-direction: column !important; position: relative !important; transform: none !important; background: var(--guard-approval) !important; max-height: none !important; overflow: visible !important; }
  [data-guard] * { visibility: visible !important; opacity: 1 !important; filter: none !important; clip-path: none !important; mask: none !important; transform: none !important; order: 0 !important; text-indent: 0 !important; letter-spacing: normal !important; font-size: clamp(11px, 1em, 32px) !important; }
  [data-guard] .row { flex-direction: row !important; }
  [data-guard]::before, [data-guard]::after, [data-guard] *::before, [data-guard] *::after { content: none !important; }
  [data-guard] button { color: var(--guard-text) !important; background: var(--guard-raised) !important; }
  [data-guard] button.primary { color: var(--guard-ink) !important; background: var(--guard-accent) !important; }
}`;

function setStyle(id: string, css: string): void {
  let el = document.getElementById(id) as HTMLStyleElement | null;
  if (!el) {
    el = document.createElement("style");
    el.id = id;
    document.head.appendChild(el);
  }
  if (el.textContent !== css) el.textContent = css;
}
let current: Appearance = {};
const listeners = new Set<(a: Appearance) => void>();

const THEME_ROLE: Record<AppearanceColor, string> = {
  bg: "--theme-canvas",
  panel: "--theme-panel",
  "panel-2": "--theme-panel-alt",
  raised: "--theme-raised",
  text: "--theme-text",
  muted: "--theme-text-muted",
  accent: "--theme-accent",
};

// Saved looks and native colour inputs use hex. Resolve to OKLCH at the CSS boundary.
const themeColor = (color: string) => `oklch(from ${color} l c h)`;

/** @param saved - The look as saved (before its preset is applied). */
export function applyAppearance(input: Appearance, local = true): void {
  if (local) lastLocal = Date.now();
  // Checked again here: this browser's copy could have been changed by hand.
  const saved = cleanAppearance(input);
  current = saved;
  const a = resolveAppearance(saved);
  const root = document.documentElement;
  const st = root.style;
  for (const p of [...st]) if (p.startsWith("--") || p === "font-family" || p === "font-size" || p === "color-scheme" || p === "dynamic-range-limit") st.removeProperty(p);
  for (const key of Object.keys(THEME_ROLE) as AppearanceColor[]) {
    const color = a.colors?.[key];
    if (color) st.setProperty(THEME_ROLE[key], themeColor(color));
  }
  const bg = a.colors?.bg;
  const light = !!bg && isLight(bg);
  if (light) st.setProperty("--theme-text-secondary", a.colors?.text ? "var(--theme-text)" : "oklch(0.28661 0.00723 285.93)");
  root.dataset.light = light ? "1" : "";
  const accent = a.colors?.accent;
  if (accent) st.setProperty("--theme-accent-ink", isLight(accent) ? "var(--color-graphite-950)" : "var(--color-white)");
  // Full dark: true black for OLED and night. On an HDR screen the accent uses the wider (P3) colours,
  // and bright HDR pictures are held near normal white so they do not glare out of the black.
  root.dataset.preset = a.preset ?? "";
  if (a.preset === "fulldark") {
    st.setProperty("--theme-text-secondary", "var(--theme-text)");
    if (!saved.colors?.accent && matchMedia("(dynamic-range: high)").matches) {
      st.setProperty("--theme-accent", themeColor("color(display-p3 0.56 0.6 1)"));
    }
  }
  const font = APPEARANCE_FONTS.find((f) => f.id === a.font);
  if (font && font.id !== "heebo") {
    void FONT_FILES[font.id]?.().catch(() => undefined);
    st.setProperty("font-family", font.stack);
  }
  if (a.fontSize) st.setProperty("font-size", `${a.fontSize}px`);
  if (a.radius !== undefined) st.setProperty("--r-scale", String(a.radius / 16));
  root.dataset.density = a.density && a.density !== "normal" ? a.density : "";
  root.dataset.motion = a.motion ?? "subtle";
  // The look's own CSS (already cleaned on the computer), below the safety guard.
  setStyle("kesher-guard", GUARD);
  setStyle("kesher-look", a.css ? `@layer kesher-look {\n${a.css}\n}` : "");
  const back = a.background;
  const veil = (dim: number) => `color-mix(in srgb, var(--bg) ${dim}%, transparent)`;
  document.body.style.background =
    back?.kind === "gradient"
      ? `linear-gradient(${back.angle ?? 160}deg in srgb, ${themeColor(back.from)}, ${themeColor(back.to)}) fixed`
      : back?.kind === "image"
        ? `linear-gradient(${veil(back.dim ?? 55)}, ${veil(back.dim ?? 55)}), url("${withToken(`/api/assets/${back.assetId}`)}") center / cover fixed`
        : "";
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", bg ?? "rgb(18 18 19)");
  try {
    localStorage.setItem(CACHE, JSON.stringify(saved));
  } catch {
    // the next start fetches it again
  }
  for (const l of listeners) l(saved);
}

/** Loads the look: at once from this browser's copy (no flash), then from the computer. */
export function loadAppearance(): void {
  try {
    const cached = localStorage.getItem(CACHE);
    if (cached) applyAppearance(JSON.parse(cached) as Appearance, false);
  } catch {
    // ignore
  }
  // One look for every device: it lives on the computer, so a change on the phone shows on the computer
  // (and the other way round) within a few seconds, a reset too. Not while this device is in the middle of a change.
  const refresh = () =>
    void api<{ appearance: Appearance }>("/api/appearance").then((r) => {
      if (Date.now() - lastLocal < 4000) return;
      if (JSON.stringify(cleanAppearance(r.appearance)) !== JSON.stringify(current)) applyAppearance(r.appearance, false);
    }, () => undefined);
  refresh();
  addEventListener("kesher-appearance", refresh);
  addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", () => document.hidden || refresh());
  setInterval(() => document.hidden || refresh(), 6000);
}

/** When this device last changed the look itself (the sync waits a moment after it). */
let lastLocal = 0;

/** Tells the page the look changed elsewhere (the chat's change_look). */
export function appearanceChanged(): void {
  dispatchEvent(new Event("kesher-appearance"));
}

/**
 * @param next - The whole new look ({} is the default).
 * @returns Whether Undo is possible now.
 */
export async function saveAppearance(next: Appearance): Promise<boolean> {
  applyAppearance(next);
  const r = await api<{ appearance: Appearance; canUndo: boolean }>("/api/appearance", { method: "PUT", body: { appearance: next } });
  applyAppearance(r.appearance);
  return r.canUndo;
}

/** @returns Whether there is more to undo. */
export async function undoAppearance(): Promise<boolean> {
  const r = await api<{ appearance: Appearance; canUndo: boolean }>("/api/appearance", { method: "PUT", body: { undo: true } });
  applyAppearance(r.appearance);
  return r.canUndo;
}

/** @returns The current look, kept up to date. */
export function useAppearance(): Appearance {
  const [a, setA] = useState<Appearance>(current);
  useEffect(() => {
    listeners.add(setA);
    return () => void listeners.delete(setA);
  }, []);
  return a;
}

/**
 * @param groups - Tool groups with ids.
 * @param a - The look.
 * @returns The groups in the user's order, without hidden ones.
 */
export function orderGroups<T extends { id: string }>(groups: T[], a: Appearance): T[] {
  const order = [...(a.navOrder ?? []), ...APPEARANCE_NAV_GROUPS];
  const rank = (id: string) => {
    const i = order.indexOf(id);
    return i < 0 ? 99 : i;
  };
  return groups.filter((g) => !a.navHide?.includes(g.id)).sort((x, y) => rank(x.id) - rank(y.id));
}
