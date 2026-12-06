/**
 * ModuleSurface: a unified wrapper that renders any module in three modes — inline (small card in chat),
 * sheet (side panel), or page (full-screen). State is preserved when switching between modes via React state
 * and localStorage for persistence across sessions.
 *
 * Usage: wrap a module's page component with <ModuleSurface module="task-inbox" mode="inline" /> and it
 * renders the same component in the requested layout, keeping its internal state intact.
 */
import { lazy, Suspense, useEffect, useState, type ComponentType, type ReactNode } from "react";
import { getLocale } from "./i18n";
import type { SurfaceCardProps } from "./surfaces";

/** The three rendering modes of a module surface. */
export type ModuleMode = "inline" | "sheet" | "page";

/** Props passed to every module's page component through ModuleSurface. */
export interface ModulePageProps {
 /** Whether this is rendered full-screen (for the page's own expand button). */
 full?: boolean;
 /** Callback to expand from sheet to full-page view. */
 onFull?: () => void;
 /** Optional extra data from the tool result (e.g. flight prices, disk stats). */
 payload?: unknown;
}

/** A module that can be rendered by ModuleSurface. */
export interface ModuleDef {
 id: string;
 title: { he: string; en: string };
 /** Lazy loader for the page component (pages have varying prop signatures). */
 // eslint-disable-next-line @typescript-eslint/no-explicit-any
 Page: () => Promise<{ default: ComponentType<any> }>;
 /** Tool names that produce this module's data. */
 tools?: readonly string[];
}

/** State stored per module instance so it survives mode switches. */
interface ModuleState {
 mode: ModuleMode;
 payload?: unknown;
}

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

/** All 8 modules from the task, mapped to their page components. */
const MODULES: Record<string, ModuleDef> = {
 "task-inbox": {
 id: "task-inbox",
 title: { he: "תיבת משימות", en: "Task Inbox" },
 Page: () => import("./pages/TaskInboxPage").then((m) => ({ default: m.TaskInboxPage })),
 tools: [],
 },
 research: {
 id: "research",
 title: { he: "ספריית מחקר", en: "Research Library" },
 Page: () => import("./pages/ResearchLibraryPage").then((m) => ({ default: m.ResearchLibraryPage })),
 tools: [],
 },
 health: {
 id: "health",
 title: { he: "בריאות המחשב", en: "PC Health" },
 Page: () => import("./pages/HealthPage").then((m) => ({ default: m.HealthPage })),
 tools: [],
 },
 remote: {
 id: "remote",
 title: { he: "שליטה מהטלפון", en: "Remote Control" },
 Page: () => import("./pages/RemotePage").then((m) => ({ default: m.RemotePage })),
 tools: ["remote_control_status"],
 },
 editors: {
 id: "editors",
 title: { he: "עורכים", en: "Editors" },
 Page: () => import("./pages/Models").then((m) => ({ default: m.ModelsPage })),
 tools: [],
 },
 travel: {
 id: "travel",
 title: { he: "טיולים", en: "Travel" },
 Page: () => import("./pages/TravelPage").then((m) => ({ default: m.TravelPage })),
 tools: ["flight_prices", "stay_search", "tour_search"],
 },
 models: {
 id: "models",
 title: { he: "ניהול מודלים", en: "Model Manager" },
 Page: () => import("./pages/Models").then((m) => ({ default: m.ModelsPage })),
 tools: [],
 },
 browser: {
 id: "browser",
 title: { he: "דפדפן", en: "Browser" },
 Page: () => import("./pages/BrowserPage").then((m) => ({ default: m.BrowserPage })),
 tools: [],
 },
};

/** Read persisted state for a module from localStorage. */
function loadState(moduleId: string): ModuleState | null {
 try {
 const raw = localStorage.getItem(`module-surface:${moduleId}`);
 return raw ? (JSON.parse(raw) as ModuleState) : null;
 } catch {
 return null;
 }
}

/** Persist state for a module to localStorage. */
function saveState(moduleId: string, state: ModuleState): void {
 try {
 localStorage.setItem(`module-surface:${moduleId}`, JSON.stringify(state));
 } catch {
 // Storage full or unavailable — silently ignore.
 }
}

/**
 * Internal renderer: shows one module in the requested mode, preserving state.
 */
function ModuleRenderer({
 moduleId,
 initialMode = "inline",
 payload,
}: {
 moduleId: string;
 initialMode?: ModuleMode;
 payload?: unknown;
}): ReactNode {
 const def = MODULES[moduleId];
 if (!def) return <p className="muted small">{L(`מודול לא נמצא: ${moduleId}`, `Module not found: ${moduleId}`)}</p>;

 const [mode, setMode] = useState<ModuleMode>(() => {
 const saved = loadState(moduleId);
 return saved?.mode ?? initialMode;
 });
 const [storedPayload, setStoredPayload] = useState<unknown>(payload);

 useEffect(() => {
 saveState(moduleId, { mode, payload: storedPayload });
 }, [moduleId, mode, storedPayload]);

 useEffect(() => {
 if (payload !== undefined) setStoredPayload(payload);
 }, [payload]);

 const title = def.title;
 const label = L(title.he, title.en);
 const PageLoader = def.Page;

 const handleExpand = () => setMode("page");

 // Inline mode: a small card with an Open button.
 if (mode === "inline") {
 return (
 <div className="card module-surface-inline" role="region" aria-label={label}>
 <div className="row wrap">
 <span className="grow"><strong>{label}</strong></span>
 <button type="button" className="small" onClick={() => setMode("sheet")}>
 {L("פתח", "Open")}
 </button>
 </div>
 </div>
 );
 }

 // Sheet mode: the page in the side panel, with an expand button.
 if (mode === "sheet") {
 return (
 <div className="module-surface-sheet" role="region" aria-label={label}>
 <div className="row wrap module-surface-header">
 <span className="grow"><strong>{label}</strong></span>
 <button type="button" className="small" onClick={handleExpand} title={L("הצג במסך מלא", "Show full screen")}>
 ⛶
 </button>
 </div>
 <Suspense fallback={<p className="muted small">{L("טוען…", "Loading…")}</p>}>
 <PageWrapper loader={PageLoader} full={false} onFull={handleExpand} payload={storedPayload} />
 </Suspense>
 </div>
 );
 }

 // Page mode: full-screen view.
 return (
 <div className="module-surface-page" role="region" aria-label={label}>
 <Suspense fallback={<p className="muted small">{L("טוען…", "Loading…")}</p>}>
 <PageWrapper loader={PageLoader} full={true} onFull={() => undefined} payload={storedPayload} />
 </Suspense>
 </div>
 );
}

/** Wrapper that loads the page component and renders it with the given props. */
function PageWrapper({
 loader,
 full,
 onFull,
 payload,
}: {
 loader: () => Promise<{ default: ComponentType<any> }>;
 full: boolean;
 onFull: () => void;
 payload?: unknown;
}): ReactNode {
 const [Component, setComponent] = useState<ComponentType<any> | null>(null);

 useEffect(() => {
 let cancelled = false;
 loader().then((m) => {
 if (!cancelled) setComponent(() => m.default);
 });
 return () => { cancelled = true; };
 }, [loader]);

 if (!Component) return null;
 return <Component full={full} onFull={onFull} payload={payload} />;
}

/** Helper to create a card component for a specific module (inline mode). */
function makeCard(moduleId: string): ComponentType<SurfaceCardProps> {
 return function Card() {
 return <ModuleRenderer moduleId={moduleId} initialMode="inline" />;
 };
}

/** Helper to create a panel component for a specific module (sheet mode). */
function makePanel(moduleId: string): ComponentType<{ item: { surface: string; kind: string; id: string }; full: boolean; onFull: () => void }> {
 return function Panel() {
 return <ModuleRenderer moduleId={moduleId} initialMode="sheet" />;
 };
}

// Export individual card and panel components for each module, as referenced in surfaces.ts.
export const ModuleCardTaskInbox = makeCard("task-inbox");
export const ModulePanelTaskInbox = makePanel("task-inbox");

export const ModuleCardResearch = makeCard("research");
export const ModulePanelResearch = makePanel("research");

export const ModuleCardHealth = makeCard("health");
export const ModulePanelHealth = makePanel("health");

export const ModuleCardRemote = makeCard("remote");
export const ModulePanelRemote = makePanel("remote");

export const ModuleCardEditors = makeCard("editors");
export const ModulePanelEditors = makePanel("editors");

export const ModuleCardTravel = makeCard("travel");
export const ModulePanelTravel = makePanel("travel");

export const ModuleCardModels = makeCard("models");
export const ModulePanelModels = makePanel("models");

export const ModuleCardBrowser = makeCard("browser");
export const ModulePanelBrowser = makePanel("browser");

/** The main ModuleSurface component (kept for backward compatibility). */
export function ModuleSurface({
 module: moduleId,
 mode: initialMode = "inline",
 payload,
}: {
 module: string;
 mode?: ModuleMode;
 payload?: unknown;
}): ReactNode {
 return <ModuleRenderer moduleId={moduleId} initialMode={initialMode} payload={payload} />;
}

/** Helper: register a module definition so it can be summoned by id. */
export function registerModule(def: ModuleDef): void {
 MODULES[def.id] = def;
}

/** List all registered module ids. */
export function listModules(): string[] {
 return Object.keys(MODULES);
}