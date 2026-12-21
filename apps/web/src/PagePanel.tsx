import { lazy, Suspense, useEffect, useState, type MouseEvent } from "react";
import { closePanel, openSurface } from "./ArtifactPanel";
import { getLocale, he$ } from "./i18n";
import { api, isRemote } from "./api";
import { PC_ONLY_ON_PHONE, pageTitle, parsePageRef, phoneDecision, type PageKind } from "./page-surface";
import { PluginFrame, usePluginUi } from "./plugins";
import type { SurfaceCardProps, SurfacePanelProps } from "./surfaces";
import { glanceLevel, glanceLine, healthGlance, type HealthSnapshot } from "./health-glance";

const StudyPage = lazy(() => import("./pages/StudyPage").then((m) => ({ default: m.StudyPage })));
const CanvasPage = lazy(() => import("./pages/CanvasPage").then((m) => ({ default: m.CanvasPage })));
const APP_VIEW = {
  usage: lazy(() => import("./pages/Usage").then((m) => ({ default: m.UsagePage }))),
  health: lazy(() => import("./pages/HealthPage").then((m) => ({ default: m.HealthPage }))),
  logs: lazy(() => import("./pages/LogsPage").then((m) => ({ default: m.LogsPage }))),
  // The research library (saved Gemini reports), the same page inside the chat.
  research: lazy(() => import("./pages/ResearchLibraryPage").then((m) => ({ default: m.ResearchLibraryPage }))),
  updates: lazy(() => import("./pages/UpdatesPage").then((m) => ({ default: m.UpdatesPage }))),
  downloads: lazy(() => import("./pages/DownloadsPage").then((m) => ({ default: m.DownloadsPage }))),
  // The task inbox with the dispatcher (rank, reason, "why?", its chat): the same page, inside the chat.
  "task-inbox": lazy(() => import("./pages/TaskInboxPage").then((m) => ({ default: m.TaskInboxPage }))),
  // The agents' runs, grouped by state; a run's transcript opens as its own page inside the panel (narrow).
  runs: lazy(() => import("./pages/RunsPage").then((m) => ({ default: m.RunsPage }))),
  // Group 1: tasks, self-work, scheduled, archived chats, chat reports and the day view open in the chat as their pages.
  tasks: lazy(() => import("./pages/TasksPage").then((m) => ({ default: m.TasksPage }))),
  "self-work": lazy(() => import("./pages/SelfWorkPage").then((m) => ({ default: m.SelfWorkPage }))),
  scheduled: lazy(() => import("./chat/ScheduledList").then((m) => ({ default: m.ScheduledPage }))),
  archived: lazy(() => import("./pages/ArchivedPage").then((m) => ({ default: m.ArchivedPage }))),
  "chat-reports": lazy(() => import("./pages/ChatReportsPage").then((m) => ({ default: m.ChatReportsPage }))),
  day: lazy(() => import("./pages/Day").then((m) => ({ default: m.DayPage }))),
  // Group 3, editable lists: the same pages; on the phone they keep their search and view.
  memory: lazy(() => import("./pages/MemoryPage").then((m) => ({ default: m.MemoryPage }))),
  knowledge: lazy(() => import("./pages/Knowledge").then((m) => ({ default: m.KnowledgePage }))),
  libraries: lazy(() => import("./pages/Libraries").then((m) => ({ default: m.LibrariesPage }))),
  personas: lazy(() => import("./pages/PersonasPage").then((m) => ({ default: m.PersonasPage }))),
  prompts: lazy(() => import("./pages/PromptsPage").then((m) => ({ default: m.PromptsPage }))),
  // Group 4, tools with their own editing: each page stays lazy, so none of them is in the chat's bundle.
  browser: lazy(() => import("./pages/BrowserPage").then((m) => ({ default: m.BrowserPage }))),
  travel: lazy(() => import("./pages/TravelPage").then((m) => ({ default: m.TravelPage }))),
  career: lazy(() => import("./pages/CareerResumePage").then((m) => ({ default: m.CareerResumePage }))),
  translate: lazy(() => import("./pages/TranslatePage").then((m) => ({ default: m.TranslatePage }))),
  compare: lazy(() => import("./pages/ComparePage").then((m) => ({ default: m.ComparePage }))),
  pipelines: lazy(() => import("./pages/PipelinesPage").then((m) => ({ default: m.PipelinesPage }))),
  nodes: lazy(() => import("./pages/NodesPage").then((m) => ({ default: m.NodesPage }))),
  batch: lazy(() => import("./pages/BatchImages").then((m) => ({ default: m.BatchImagesPage }))),
  "claude-import": lazy(() => import("./pages/ClaudeImport").then((m) => ({ default: m.ClaudeImportPage }))),
  bank: lazy(() => import("./pages/BankPage").then((m) => ({ default: m.BankPage }))),
  lens: lazy(() => import("./pages/LensPage").then((m) => ({ default: m.LensPage }))),
  ideas: lazy(() => import("./pages/IdeasPage").then((m) => ({ default: m.IdeasPage }))),
  design: lazy(() => import("./pages/DesignPage").then((m) => ({ default: m.DesignPage }))),
  // Group 2, settings pages: the same pages (Customize reads its tab from the address, Settings from `section`).
  models: lazy(() => import("./pages/Models").then((m) => ({ default: m.ModelsPage }))),
  parts: lazy(() => import("./pages/Customize").then((m) => ({ default: () => <m.CustomizePage hash="#/parts" /> }))),
  connections: lazy(() => import("./pages/Customize").then((m) => ({ default: () => <m.CustomizePage hash="#/connections" /> }))),
  plugins: lazy(() => import("./pages/Customize").then((m) => ({ default: () => <m.CustomizePage hash="#/plugins" /> }))),
  remote: lazy(() => import("./pages/RemotePage").then((m) => ({ default: m.RemotePage }))),
  // Group 5, PC-only or platform pages (on the phone the PC-only ones are a card, see PcOnlyCard).
  games: lazy(() => import("./pages/GamesPage").then((m) => ({ default: () => <m.GamesPage /> }))),
  stremio: lazy(() => import("./pages/StremioPage").then((m) => ({ default: m.StremioPage }))),
  unreal: lazy(() => import("./pages/UnrealPage").then((m) => ({ default: () => <m.UnrealPage /> }))),
  unity: lazy(() => import("./pages/UnrealPage").then((m) => ({ default: () => <m.UnrealPage kind="unity" /> }))),
  godot: lazy(() => import("./pages/GodotPage").then((m) => ({ default: m.GodotPage }))),
  training: lazy(() => import("./pages/TrainingPage").then((m) => ({ default: m.TrainingPage }))),
  community: lazy(() => import("./pages/Community").then((m) => ({ default: m.CommunityPage }))),
  apps: lazy(() => import("./pages/AppsPage").then((m) => ({ default: m.AppsPage }))),
  "mini-apps": lazy(() => import("./pages/MiniAppsPage").then((m) => ({ default: m.MiniAppsPage }))),
  watch: lazy(() => import("./pages/InboxPage").then((m) => ({ default: () => <m.InboxPage tab="screen" /> }))),
  inbox: lazy(() => import("./pages/InboxPage").then((m) => ({ default: () => <m.InboxPage /> }))),
} as const;
const SettingsPage = lazy(() => import("./pages/Settings").then((m) => ({ default: m.SettingsPage })));
const PluginPage = lazy(() => import("./pages/PluginPage").then((m) => ({ default: m.PluginPage })));

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);
const ICON: Record<PageKind, string> = { study: "🎓", canvas: "🎨", "plugin-page": "🧩", "plugin-panel": "🧩", app: "📄" };

/** The chat's card for a page: its icon, name and Open (the page itself loads only when opened). */
export function PageCard({ item }: SurfaceCardProps) {
  const page = parsePageRef(item.id);
  if (!page) return null;
  const title = item.title || pageTitle(page.kind, page.ref, getLocale() === "he" ? "he" : "en");
  if (page.ref === "#/health") return <HealthChatCard title={title} onOpen={() => openSurface(item)} />;
  return (
    <button type="button" className="item-card" onClick={() => openSurface(item)} aria-label={`${L("פתיחה", "Open")}: ${title}`}>
      <span className="item-card-icon" aria-hidden>{ICON[page.kind]}</span>
      <span className="item-card-text"><strong dir="auto">{title}</strong><small className="muted" dir="ltr">{page.ref}</small></span>
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </button>
  );
}

/**
 * The chat's card for PC Health: the numbers in one line ("Processor 34% · 62°C · RTX 3090 71°C · Memory 18/64 GB"),
 * a dot for the worst level, and Open (the whole page, full screen on the phone). Read once when shown; over remote
 * it asks the PC like the page does.
 */
function HealthChatCard({ title, onOpen }: { title: string; onOpen: () => void }) {
  const [line, setLine] = useState<{ text: string; level: string } | null | "failed">(null);
  useEffect(() => {
    let alive = true;
    void api<HealthSnapshot>(`/api/pc-health?lang=${getLocale()}`).then(
      (d) => {
        const g = healthGlance(d, getLocale() === "he");
        if (alive) setLine({ text: glanceLine(g), level: glanceLevel(g) });
      },
      () => alive && setLine("failed"),
    );
    return () => {
      alive = false;
    };
  }, []);
  const sub = line === null ? L("בודק…", "Checking…") : line === "failed" ? L("המחשב לא ענה. פתח לנסות שוב.", "The PC did not answer. Open to try again.") : line.text;
  return (
    <button type="button" className="item-card health-chat-card" onClick={onOpen} aria-label={`${L("פתיחה", "Open")}: ${title}`}>
      <span className="item-card-icon" aria-hidden>🩺</span>
      <span className="item-card-text"><strong dir="auto">{title}</strong><small className="muted" dir="auto">{sub}</small></span>
      {line && line !== "failed" && <span className={`health-dot glance-dot ${line.level}`} role="img" aria-label={line.level === "bad" ? L("דחוף", "Urgent") : line.level === "warn" ? L("כדאי לבדוק", "Worth a look") : L("תקין", "Fine")} />}
      <span className="item-card-open">{L("פתיחה", "Open")} ›</span>
    </button>
  );
}

/** What a PC-only page is, and "open on the PC" (the phone's panel for it: the page would only fail there). */
function PcOnlyCard({ route, title }: { route: string; title: string }) {
  const what = PC_ONLY_ON_PHONE[route];
  return (
    <section className="card" role="status">
      <h2 dir="auto">{title}</h2>
      {what && <p dir="auto">{getLocale() === "he" ? what.he : what.en}</p>}
      <p className="muted small" dir="auto">{L("העמוד הזה עובד רק במחשב. פתח אותו שם, או בקש מהסוכן לעשות את זה בשבילך.", "This page works only on the PC. Open it there, or ask the agent to do it for you.")}</p>
      <strong>{L("פתח במחשב", "Open on the PC")}</strong>
    </section>
  );
}

/**
 * A page inside the chat's side panel: the Study page, the Canvas board, or a plugin's page or panel, the same
 * component as its full page (so it is never a second copy to keep in step). Links to other Study pages stay in the
 * panel; "↗" opens the page itself, "⛶" full screen (the phone's panel is full screen already).
 *
 * @param props - `item.id`: the address (`#/study/<course>`, `#/canvas/<id>`, `#/p/<plugin>/<page>`, `#/panel/<plugin>/<panel>`).
 */
export function PagePanel({ item, full, onFull }: SurfacePanelProps) {
  const [ref, setRef] = useState(item.id);
  const page = parsePageRef(ref);
  const { panels } = usePluginUi();
  const title = item.title || (page ? pageTitle(page.kind, page.ref, getLocale() === "he" ? "he" : "en") : item.id);
  // A link to another Study page (or Settings section) opens in the panel instead of leaving the chat.
  const keep = (e: MouseEvent) => {
    const a = (e.target as HTMLElement).closest("a");
    const href = a?.getAttribute("href") ?? "";
    const keepable = page?.kind === "study" ? /^#\/study(\/|$)/ : page?.ref.startsWith("#/settings") ? /^#\/settings\// : undefined;
    if (keepable?.test(href) && !e.defaultPrevented && parsePageRef(href.split("?")[0]!)) {
      e.preventDefault();
      setRef(href.split("?")[0]!);
    }
  };
  // Study's own buttons (`go()` in pages/study/common.ts) also stay in the panel while a Study page is shown.
  const study = page?.kind === "study";
  useEffect(() => {
    if (!study) return undefined;
    let release: (() => void) | undefined;
    let gone = false;
    void import("./pages/study/common").then((m) => {
      if (!gone) release = m.keepStudyIn((h) => {
        const to = parsePageRef(h.split("?")[0]!);
        if (to?.kind !== "study") return false;
        setRef(to.ref);
        return true;
      });
    });
    return () => {
      gone = true;
      release?.();
    };
  }, [study]);
  const parts = (page?.ref ?? "").split("/").slice(2);
  const panel = page?.kind === "plugin-panel" ? panels.find((p) => p.pluginId === parts[0] && p.id === parts[1]) : undefined;
  return (
    <>
      <div className="artifact-bar">
        <button type="button" className="ghost artifact-back" onClick={closePanel}>‹ {L("חזרה לצ'אט", "Back to chat")}</button>
        <strong className="grow" dir="auto">{title}</strong>
        {page && page.kind !== "plugin-panel" && phoneDecision(page.ref, isRemote()) !== "open-on-pc" && <button type="button" className="ghost" title={L("פתיחה בעמוד מלא", "Open full page")} aria-label={L("פתיחה בעמוד מלא", "Open full page")} onClick={() => { location.hash = page.ref; }}>↗</button>}
        <button type="button" className="ghost artifact-wide-only" title={L("מסך מלא", "Full screen")} aria-label={L("מסך מלא", "Full screen")} aria-pressed={full} onClick={onFull}>⛶</button>
        <button type="button" className="ghost artifact-close" title={L("סגור", "Close")} aria-label={L("סגור", "Close")} onClick={closePanel}>✕</button>
      </div>
      <div className="page-panel-body" onClick={keep}>
        <Suspense fallback={<p className="muted small">…</p>}>
          {page?.kind === "study" && <StudyPage key={page.ref} hash={page.ref} />}
          {page?.kind === "canvas" && <CanvasPage key={page.ref} id={parts[0]!} />}
          {page?.kind === "app" && (() => {
            const route = page.ref.slice(2).split("/")[0]!;
            if (phoneDecision(page.ref, isRemote()) === "open-on-pc") return <PcOnlyCard route={route} title={title} />;
            // Settings opens one section (`#/settings/<section>`); its own links are kept in the panel below.
            if (route === "settings") return <SettingsPage key={page.ref} section={parts[0] ?? "general"} />;
            const View = APP_VIEW[route as keyof typeof APP_VIEW];
            return View ? <View /> : null;
          })()}
          {page?.kind === "plugin-page" && <PluginPage key={page.ref} route={parts.join("/")} />}
          {page?.kind === "plugin-panel" && (panel ? <PluginFrame pluginId={panel.pluginId} file={panel.file} title={panel.title} {...(item.convId ? { conversationId: item.convId } : {})} uses={panel.uses ?? []} /> : <p className="muted small" role="status">{L("התוסף עוד לא נטען…", "The plugin is not loaded yet…")}</p>)}
          {!page && <p className="muted small" role="status">{L("אי אפשר לפתוח את העמוד הזה כאן.", "This page cannot open here.")}</p>}
        </Suspense>
      </div>
    </>
  );
}
