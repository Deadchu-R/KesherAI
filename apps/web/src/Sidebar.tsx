import { BrandMark } from "./ui/BrandMark";
import { useEffect, useRef, useState, type ReactNode, lazy, Suspense } from "react";
import { createPortal } from "react-dom";
import { askConfirm, askText } from "./ui/askText";
import { splitArchived } from "./chat-archive";
import { setArchived } from "./pages/ArchivedPage";
import { branding, type ConversationSummary } from "@kesher/shared";
import { ToolIcon } from "./ToolIcon";
import { categoryStyle } from "./category-hue";
import { Glyph } from "./ui/Glyph";
import { NAV_ICONS } from "./nav-icons";
import { SidebarShortcuts } from "./SidebarShortcuts";
import { SidebarEdit } from "./SidebarEdit";
import { useAppMenu } from "./AppMenu";
import { LeadBadge } from "./LeadBadge";
import { api, appHome, disconnectComputer, isRemote } from "./api";
import { createConversation, desktop, refreshLibrary, toast, useActivity, useLibrary } from "./library";
import { getLocale, switchLocale, t } from "./i18n";
import { CodeTrainingQuestion } from "./CodeTrainingQuestion";
import { SshFolder } from "./SshFolder";
import { NEW_CODE_EVENT } from "./AppBar";
import { usePluginUi } from "./plugins";
import { pageHidden, simpleHidden } from "@kesher/shared";
import { useParts } from "./parts";
import { useNewVersion } from "./new-version";
import { AccountButton } from "./AccountButton";
import { RESEARCH_HREF, useResearchWaiting } from "./research-waiting";
import { Select } from "./ui/Select";
import { Menu, MenuItem, MenuSeparator } from "./ui/Menu";
import { reorderOver } from "./list-order";
import { WindowedRows } from "./ShowMoreRows";
import { Button } from "./ui/Button";

// The sharing dialog loads when it is opened, not with the first paint.
const ProjectShare = lazy(() => import("./ProjectShare").then((m) => ({ default: m.ProjectShare })));

/** A dialog for a new code session or a new project. */
function NewDialog({ kind, onClose }: { kind: "code" | "project"; onClose: () => void }) {
  const { projects } = useLibrary();
  const [folder, setFolder] = useState("");
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  const [projectId, setProjectId] = useState("");
  const [error, setError] = useState("");
  const project = projects.find((p) => p.id === projectId);

  async function submit() {
    setError("");
    try {
      if (kind === "project") {
        const p = await api<{ id: string }>("/api/projects", {
          method: "POST",
          body: { name, ...(folder ? { workspace: folder } : {}), ...(instructions ? { instructions } : {}) },
        });
        await refreshLibrary();
        if (folder) await createConversation({ kind: "code", projectId: p.id });
      } else {
        await createConversation({ kind: "code", ...(projectId ? { projectId } : {}), ...(folder ? { workspace: folder } : {}) });
      }
      onClose();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  // On the page itself: inside the sticky sidebar a later layer (the report's masked donut) was drawn over it.
  return createPortal(
    <div className="dialog-backdrop" role="presentation" onClick={onClose}>
      <form
        className="dialog card"
        role="dialog"
        aria-modal="true"
        aria-label={kind === "project" ? t("newProject") : t("newCode")}
        onClick={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <h2>{kind === "project" ? t("newProject") : t("newCode")}</h2>
        {kind === "project" && (
          <label>
            {t("name")}
            <input required autoFocus value={name} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        {kind === "code" && projects.length > 0 && (
          <label>
            {t("project")}
            <Select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">{t("noProject")}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </label>
        )}
        {!(kind === "code" && project?.workspace) && (
          <label>
            {t("folder")}
            <div className="row">
              <input className="grow" dir="ltr" required={kind === "code"} placeholder={t("folderHint")} value={folder} onChange={(e) => setFolder(e.target.value)} />
              {desktop() && (
                <Button type="button" onClick={() => void desktop()!.pickFolder().then((f) => f && setFolder(f))}>
                  {t("browse")}
                </Button>
              )}
            </div>
          </label>
        )}
        {!(kind === "code" && project?.workspace) && <SshFolder onPath={setFolder} />}
        <CodeTrainingQuestion folder={(kind === "code" && project?.workspace) || folder} />
        {kind === "project" && (
          <label>
            {t("instructions")}
            <textarea rows={3} value={instructions} onChange={(e) => setInstructions(e.target.value)} />
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <div className="row" style={{ justifyContent: "flex-end" }}>
          <Button type="button" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="primary">
            {t("create")}
          </Button>
        </div>
      </form>
    </div>,
    document.body,
  );
}

/** A chat's last messages, kept while the page is open (the preview on hover asks once per chat and change). */
const peeks = new Map<string, Array<{ who: string; text: string }>>();

/**
 * A short read-only look at a chat when the pointer rests on it (desktop only; nothing on touch), like Open WebUI.
 *
 * @returns Props for the link and the preview to draw.
 */
function useChatPeek(c: ConversationSummary): { props: { onMouseEnter: () => void; onMouseLeave: () => void }; view: ReactNode } {
  const [shown, setShown] = useState<Array<{ who: string; text: string }> | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const key = `${c.id}@${c.updatedAt}`;
  const enter = () => {
    if (!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const have = peeks.get(key);
      if (have) return setShown(have);
      void api<{ messages: Array<{ who: string; text: string }> }>(`/api/conversations/${c.id}/peek`).then(
        (r) => {
          peeks.set(key, r.messages);
          setShown(r.messages);
        },
        () => undefined,
      );
    }, 400);
  };
  const leave = () => {
    window.clearTimeout(timer.current);
    setShown(null);
  };
  useEffect(() => {
    return () => window.clearTimeout(timer.current);
  }, []);
  const he = getLocale() === "he";
  const view =
    shown && shown.length ? (
      <div className="conv-peek" role="tooltip">
        {shown.map((m, i) => (
          <p key={i} dir="auto" className={m.who === "user" ? "you" : ""}>
            <b>{m.who === "user" ? (he ? "אני: " : "Me: ") : ""}</b>
            {m.text}
          </p>
        ))}
      </div>
    ) : null;
  return { props: { onMouseEnter: enter, onMouseLeave: leave }, view };
}

function ConversationLink({ c, active }: { c: ConversationSummary; active: boolean }) {
  const state = useActivity()[c.id];
  const he = getLocale() === "he";
  const peek = useChatPeek(c);
  // Archive instead of delete (chat-archive.ts): the chat leaves the list and is kept; #/archived restores or deletes it.
  const archive = async () => {
    try {
      await setArchived(c.id, true);
      if (active) location.hash = "#/";
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const rename = async () => {
    const title = (await askText(he ? "שם חדש לצ'אט" : "A new name for the chat", c.title))?.trim();
    if (!title || title === c.title) return;
    await api(`/api/conversations/${c.id}`, { method: "PATCH", body: { title } }).then(() => refreshLibrary(), (e: Error) => toast(e.message));
  };
  /** Marks or unmarks the chat as a test (or pins it): one PATCH, then the lists are read again. */
  const patch = (body: { test?: boolean; pinned?: boolean }) =>
    void api(`/api/conversations/${c.id}`, { method: "PATCH", body }).then(() => refreshLibrary(), (e: Error) => toast(e.message));
  return (
    <div className="conv-row" {...peek.props}>
      <a href={`#/c/${c.id}`} className="nav-link conv-link" aria-current={active ? "page" : undefined} title={c.title}>
        <span className="conv-kind" aria-hidden="true">
          {c.kind === "code" ? "</>" : "•"}
        </span>
        <span className="conv-title">{c.title}</span>
        {c.test && c.pinned && <span className="conv-pin" aria-label={he ? "נעוץ" : "Pinned"} title={he ? "נעוץ: הניקוי לא ימחק אותו" : "Pinned: the cleanup keeps it"}>📌</span>}
        {state && <span className={`conv-live ${state}`} title={state === "running" ? t("convRunning") : t("convWaiting")} aria-label={state === "running" ? t("convRunning") : t("convWaiting")} />}
      </a>
      <Menu trigger="⋯" triggerClassName="icon-btn conv-more" aria-label={he ? `אפשרויות: ${c.title}` : `Options: ${c.title}`}>
        <MenuItem icon="✏" onSelect={() => void rename()}>{he ? "שינוי שם" : "Rename"}</MenuItem>
        <MenuItem icon="🧪" onSelect={() => patch({ test: !c.test })}>{c.test ? (he ? "לא צ'אט בדיקה" : "Not a test chat") : (he ? "סימון כצ'אט בדיקה" : "Mark as a test chat")}</MenuItem>
        {c.test && <MenuItem icon="📌" onSelect={() => patch({ pinned: !c.pinned })}>{c.pinned ? (he ? "ביטול נעיצה" : "Unpin") : (he ? "נעיצה (הניקוי לא ימחק)" : "Pin (the cleanup keeps it)")}</MenuItem>}
        <MenuSeparator />
        <MenuItem icon="🗄" onSelect={() => void archive()}>{he ? "העברה לארכיון" : "Archive"}</MenuItem>
      </Menu>
      {peek.view}
    </div>
  );
}

const TESTS_OPEN_KEY = "kesher.side.testsOpen";
const RUNS_SHOWN_KEY = "kesher.side.showRuns";
const RUNS_STEP = 100;
const RUNS_MAX = 500;

/**
 * The sidebar's closed "Tests" section (Roee, 29.11): test chats (core test-chats.ts) stay out of the lists above and
 * fold here, with a count. Open or closed is kept per device; "Clean tests" removes every unpinned test chat after the
 * app's own confirm.
 *
 * @param props.chats - The test chats (not archived).
 * @param props.activeId - The open chat, shown open when it is one of them.
 */
function TestChatsSection({ chats, activeId }: { chats: ConversationSummary[]; activeId: string }) {
  const he = getLocale() === "he";
  // Kept open or closed per device; never chosen yet: open only while one of its chats is the open one.
  const [open, setOpenState] = useState<boolean | null>(() => {
    try {
      const v = localStorage.getItem(TESTS_OPEN_KEY);
      return v === null ? null : v === "1";
    } catch {
      return null;
    }
  });
  const shown = open ?? chats.some((c) => c.id === activeId);
  const toggle = () => {
    const next = !shown;
    setOpenState(next);
    try {
      localStorage.setItem(TESTS_OPEN_KEY, next ? "1" : "0");
    } catch {
      // Private mode or a full storage: the section still opens, only not remembered.
    }
  };
  const clean = async () => {
    const kept = chats.filter((c) => c.pinned).length;
    const q = he
      ? `למחוק את צ'אטי הבדיקה (${chats.length - kept})?${kept ? `\nנעוצים (${kept}) יישארו.` : ""}`
      : `Delete the test chats (${chats.length - kept})?${kept ? `\nPinned ones (${kept}) stay.` : ""}`;
    if (!(await askConfirm(q, { yes: he ? "מחיקה" : "Delete", danger: true }))) return;
    try {
      const r = await api<{ removed: number }>("/api/conversations/cleanup-tests", { method: "POST", body: { olderThanHours: 0 } });
      if (chats.some((c) => c.id === activeId && !c.pinned)) location.hash = "#/";
      toast(he ? `נמחקו ${r.removed} צ'אטי בדיקה` : `${r.removed} test chats deleted`);
    } catch (e) {
      toast((e as Error).message);
    }
    void refreshLibrary();
  };
  return (
    <div className={`side-tests${shown ? " open" : ""}`}>
      <div className="section-head side-tests-head">
        <button type="button" className="side-tests-toggle" aria-expanded={shown} onClick={toggle}>
          <span aria-hidden="true">{shown ? "▾" : "▸"}</span> {he ? "בדיקות" : "Tests"} <span className="count-badge">{chats.length}</span>
        </button>
        {shown && chats.some((c) => !c.pinned) && (
          <button type="button" className="link-btn side-tests-clean" onClick={() => void clean()}>{he ? "נקה בדיקות" : "Clean tests"}</button>
        )}
      </div>
      {shown && <WindowedRows items={chats} keep={(c) => c.id === activeId} moreClassName="side-more" render={(c) => <ConversationLink key={c.id} c={c} active={c.id === activeId} />} />}
    </div>
  );
}

/**
 * "Show task runs": the chats that task runs made (core runs.ts) are left out of the lists; this switch reads them
 * in batches and lists them below. On or off is kept per device. No model turn.
 *
 * @param props.activeId - The open chat.
 * @param props.library - The sidebar's chat list; the runs are read again when it changes (rename, delete, new run).
 */
function TaskRunsSection({ activeId, library }: { activeId: string; library: ConversationSummary[] }) {
  const he = getLocale() === "he";
  const [shown, setShown] = useState(() => {
    try {
      return localStorage.getItem(RUNS_SHOWN_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [request, setRequest] = useState({ limit: RUNS_STEP });
  const [loaded, setLoaded] = useState<{ runs: ConversationSummary[]; limit: number } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  useEffect(() => {
    if (!shown) return;
    let live = true;
    const { limit } = request;
    const load = async () => {
      try {
        let all = await api<ConversationSummary[]>(`/api/conversations?runs=only&limit=${limit}`);
        // Older servers can treat runs=only as a plain conversation list.
        if (live && !all.some((c) => c.run)) all = await api<ConversationSummary[]>("/api/conversations?runs=1");
        if (live) setLoaded({ runs: all.filter((c) => c.run && !c.archived).slice(0, limit), limit });
      } catch (e) {
        if (live) toast((e as Error).message);
      } finally {
        if (live) setLoadingMore(false);
      }
    };
    void load();
    return () => {
      live = false;
    };
  }, [shown, library, request]);
  const runs = loaded?.runs;
  const toggle = () => {
    setShown(!shown);
    try {
      localStorage.setItem(RUNS_SHOWN_KEY, shown ? "0" : "1");
    } catch {
      // Private mode or a full storage: the switch still works, only not remembered.
    }
  };
  return (
    <div className="side-tests">
      <div className="section-head side-tests-head">
        <button type="button" className="side-tests-toggle" aria-expanded={shown} onClick={toggle}>
          <span aria-hidden="true">{shown ? "▾" : "▸"}</span> {shown ? (he ? "הסתרת ריצות משימות" : "Hide task runs") : he ? "הצגת ריצות משימות" : "Show task runs"}
          {shown && runs && <span className="count-badge">{runs.length}</span>}
        </button>
      </div>
      {shown && runs?.length === 0 && <p className="muted" style={{ padding: "0 12px" }}>{he ? "אין ריצות משימות." : "No task runs."}</p>}
      {shown && runs?.map((c) => <ConversationLink key={c.id} c={c} active={c.id === activeId} />)}
      {shown && loaded && loaded.runs.length === loaded.limit && loaded.limit < RUNS_MAX && (
        <button type="button" className="link-btn show-more-rows side-more" disabled={loadingMore} onClick={() => {
          setLoadingMore(true);
          setRequest({ limit: Math.min(loaded.limit + RUNS_STEP, RUNS_MAX) });
        }}>
          {he ? "הצג עוד" : "Show more"}
        </button>
      )}
    </div>
  );
}

/** The left sidebar: new buttons, projects with their conversations, other screens. */
/** The menu's pages in groups (the sidebar, and the top bar's menu on a phone). Plugin pages join "create". */
export const NAV_GROUPS: Array<{ id: string; icon: string; label: Parameters<typeof t>[0]; items: Array<[string, Parameters<typeof t>[0]]> }> = [
  { id: "create", icon: "🎨", label: "navCreate", items: [["#/images", "images"], ["#/bank", "bankNav"], ["#/canvas", "canvasNav"], ["#/slides", "slidesNav"], ["#/docs", "docsNav"], ["#/sheets", "sheetsNav"], ["#/lens", "lensNav"], ["#/batch", "batchNav"], ["#/nodes", "nodesNav"], ["#/games", "gamesNav"], ["#/unreal", "unrealNav"], ["#/unity", "unityNav"], ["#/godot", "godotNav"], ["#/training", "trainingNav"]] },
  { id: "work", icon: "🧠", label: "navWork", items: [["#/study", "studyNav"], ["#/ideas", "ideasNav"], ["#/knowledge", "knowledgeNav"], ["#/libraries", "librariesNav"], ["#/mini-apps", "miniAppsNav"], ["#/day", "dayNav"], ["#/compare", "compareNav"], ["#/browser", "browserNav"], ["#/travel", "travelNav"], ["#/pipelines", "pipelinesNav"], ["#/inbox", "inboxNav"], ["#/tasks", "tasksNav"], ["#/task-inbox", "taskInboxNav"], ["#/task-inbox?research", "researchPromptsNav"], ["#/research", "researchNav"], ["#/runs", "runsNav"], ["#/self-work", "selfWorkNav"], ["#/design", "designNav"]] },
  { id: "assistant", icon: "🤖", label: "navAssistant", items: [["#/personas", "personasNav"], ["#/chat-reports", "chatReportsNav"], ["#/stremio", "stremioNav"], ["#/memory", "memoryNav"], ["#/prompts", "promptsNav"], ["#/translate", "translateNav"], ["#/community", "communityNav"], ["#/usage", "usageNav"], ["#/scheduled", "scheduledNav"]] },
  { id: "system", icon: "⚙", label: "navSystem", items: [["#/models", "models"], ["#/downloads", "downloads"], ["#/connections", "customizeNav"], ["#/health", "healthNav"], ["#/companion", "companionNav"], ["#/logs", "logsNav"], ["#/remote", "remoteNav"], ["#/updates", "updatesNav"], ["#/settings", "settings"]] },
];

export { NAV_ICONS };

const PIN_KEY = "kesher.pins";
export const DEFAULT_PINS = ["#/images", "#/docs", "#/knowledge", "#/models"];
let pins: string[] | null = null;
const pinListeners = new Set<() => void>();

/**
 * The pages pinned to the top of the sidebar: one list on the computer (/api/pins), so the phone and the computer
 * show the same menu (Roee: "one unified menu"). A copy in this browser shows it at once; the computer's list
 * replaces it when it arrives. A device whose pins were changed before this (kept only here) gives them to the
 * computer once, when the computer has none yet.
 *
 * @returns The pinned pages and a toggle.
 */
export function usePins(): [string[], (href: string) => void] {
  const [, tick] = useState(0);
  useEffect(() => {
    const on = () => tick((n) => n + 1);
    pinListeners.add(on);
    return () => void pinListeners.delete(on);
  }, []);
  if (!pins) {
    let local: string[] | null = null;
    try {
      local = JSON.parse(localStorage.getItem(PIN_KEY) ?? "null") as string[] | null;
    } catch {
      local = null;
    }
    pins = local ?? DEFAULT_PINS;
    if (!pinsAsked) {
      pinsAsked = true;
      void api<{ pins: string[] | null }>("/api/pins").then(
        (r) => {
          if (r.pins) applyPins(r.pins, false);
          else if (local) void savePins(local);
        },
        () => undefined,
      );
    }
  }
  const toggle = (href: string) => {
    const next = pins!.includes(href) ? pins!.filter((x) => x !== href) : [...pins!, href];
    applyPins(next, true);
  };
  return [pins, toggle];
}

let pinsAsked = false;
const savePins = (next: string[]) => api("/api/pins", { method: "PUT", body: { pins: next } }).catch(() => undefined);
/** Shows a list of pins (and keeps it on the computer when it is the user's change). */
function applyPins(next: string[], save: boolean): void {
  pins = next;
  try {
    localStorage.setItem(PIN_KEY, JSON.stringify(pins));
  } catch {
    // only for this visit
  }
  pinListeners.forEach((l) => l());
  if (save) void savePins(next);
}

/** Puts the pinned pages in a new order (long press and drag in the sidebar, or the ✏ edit mode). */
export function setPinOrder(next: string[]): void {
  applyPins(next, true);
}

/** Shows pins that were changed on the computer (the design assistant's change_menu). */
export function showPins(next: string[] | null): void {
  applyPins(next ?? DEFAULT_PINS, false);
}

/**
 * Long press, then drag, to reorder a list of links (mouse or finger).
 * A short press still opens the link; moving before the press is long
 * enough scrolls as usual.
 *
 * @param order - The items, in order.
 * @param onOrder - Saves the new order.
 */
function useDragOrder(order: string[], onOrder: (next: string[]) => void) {
  const [dragging, setDragging] = useState<string | null>(null);
  const press = useRef<{ id: string; x: number; y: number; timer: number } | null>(null);
  const moved = useRef(false);
  // While dragging with a finger, the page must not scroll (that would cancel the drag).
  useEffect(() => {
    if (!dragging) return;
    const stop = (e: TouchEvent) => e.preventDefault();
    document.addEventListener("touchmove", stop, { passive: false });
    return () => document.removeEventListener("touchmove", stop);
  }, [dragging]);
  const cancel = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  const props = (id: string) => ({
    "data-drag-id": id,
    // A link's own drag (to the address bar) would take over the mouse.
    draggable: false,
    onDragStart: (e: React.DragEvent) => e.preventDefault(),
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      moved.current = false;
      const el = e.currentTarget;
      const pointer = e.pointerId;
      press.current = {
        id,
        x: e.clientX,
        y: e.clientY,
        timer: window.setTimeout(() => {
          setDragging(id);
          moved.current = true;
          try {
            el.setPointerCapture(pointer);
          } catch {
            // the pointer is gone
          }
          navigator.vibrate?.(12);
        }, 450),
      };
    },
    onPointerMove: (e: React.PointerEvent<HTMLElement>) => {
      if (!dragging) {
        if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 8) cancel();
        return;
      }
      e.preventDefault();
      const over = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-drag-id]")?.dataset.dragId;
      const next = over ? reorderOver(order, dragging, over) : null;
      if (next) onOrder(next);
    },
    onPointerUp: () => {
      cancel();
      setDragging(null);
    },
    onPointerCancel: () => {
      cancel();
      setDragging(null);
    },
    onClick: (e: React.MouseEvent) => {
      // The press that ended a drag does not open the page.
      if (moved.current) {
        e.preventDefault();
        moved.current = false;
      }
    },
    onContextMenu: (e: React.MouseEvent) => {
      if (press.current || dragging) e.preventDefault();
    },
  });
  return { dragging, props };
}

/** Every menu page, in menu order. */
export const NAV: Array<[string, Parameters<typeof t>[0]]> = NAV_GROUPS.flatMap((g) => g.items);

/**
 * @returns The menu's pages, without the parts that are off, with the
 *   pages plugins add (the image editor, …) in "create", as
 *   `[href, label, group]`.
 */
export function useNavItems(): Array<{ href: string; label: string; group: string }> {
  const { parts, simple } = useParts();
  const { pages } = usePluginUi();
  const off = Object.fromEntries(parts.filter((p) => !p.on).map((p) => [p.id, false]));
  return NAV_GROUPS.flatMap((g) => [
    ...g.items.filter(([h]) => !pageHidden(off, h) && !simpleHidden(simple, h)).map(([href, key]) => ({ href, label: t(key), group: g.id })),
    ...(g.id === "create" && !simple ? pages.map((p) => ({ href: `#/p/${p.pluginId}/${p.id}`, label: `${p.icon ? `${p.icon} ` : ""}${p.title}`, group: g.id })) : []),
  ]);
}

/**
 * The app's side menu: the chats, the page groups, the plugins' pages and the computers.
 *
 * @param props.hash - The page address now (to mark the open page).
 * @param props.online - Whether the server answers (null while checking).
 * @param props.open - Whether the menu is open (on the phone).
 * @param props.onLocale - Called after the language changes.
 */
export function Sidebar({ hash, online, open: menuOpen, onLocale }: { hash: string; online: boolean | null; open: boolean; onLocale: () => void }) {
  const { projects, conversations } = useLibrary();
  // Sharing a project with a guest (ProjectShare, docs/COLLABORATION.md).
  const [sharing, setSharing] = useState<{ id: string; name: string } | null>(null);
  const [dialog, setDialog] = useState<"code" | "project" | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const searching = useSearching();
  // ✏: the menu becomes a list to reorder, hide and add to (like Linear's "Customize sidebar").
  const [editing, setEditing] = useState(false);
  const [version, setVersion] = useState("");
  const activeId = hash.startsWith("#/c/") ? hash.slice(4) : "";
  // The code side: its start screen, or an open code session.
  const inCode = hash === "#/code" || conversations.find((c) => c.id === activeId)?.kind === "code";

  useEffect(() => {
    const open = () => setDialog("code");
    addEventListener(NEW_CODE_EVENT, open);
    return () => removeEventListener(NEW_CODE_EVENT, open);
  }, []);

  useEffect(() => {
    api<{ version: string; commit?: string }>("/api/version")
      .then((v) => setVersion(`v${v.version}${v.commit ? ` · ${v.commit}` : ""}`))
      .catch(() => undefined);
  }, []);

  // Chats that routines started keep to their own folded group, so they do not push the user's own chats down.
  // Archived chats stay out of the lists (one link to #/archived at the end).
  // Test chats (core test-chats.ts) fold into their own closed section at the bottom.
  const { active: notArchived, archived } = splitArchived(conversations);
  const listed = notArchived.filter((c) => !c.test);
  const tests = notArchived.filter((c) => c.test);
  const byRoutine = listed.filter((c) => !c.projectId && c.source === "routine");
  const loose = listed.filter((c) => !c.projectId && c.source !== "routine");
  // A newer version next to "Updates".
  const newVersion = useNewVersion();
  const app = useAppMenu();
  const [pinned] = usePins();
  // Pinned tools in the user's own order (long press and drag to change it), from the shared menu.
  const pinnedItems = app.pinned.map((e) => ({ href: e.href!, label: e.label, group: e.group ?? "" }));
  const pinDrag = useDragOrder(pinnedItems.map((n) => n.href), (order) => setPinOrder([...order, ...pinned.filter((h) => !order.includes(h))]));

  return (
    <nav className={`sidebar${menuOpen ? " open" : ""}`} aria-label="Main">
      <SidebarGrip />
      {/* The redesign (2026-11): the "new" button first, then search; the "Jump to" menu is gone (it repeated what
          the sidebar already shows: new chat, models, pictures, settings and the recent chats). */}
      {!searching && <div className="sidebar-actions">
        {/* The same main actions as every other menu (useAppMenu). One "new" button, for the side you are on (the
            top bar's Chat / Code switch goes to the other): "New chat" in a chat, "New code session" in code. */}
        {app.main.filter((e) => (inCode ? e.key !== "new-chat" : e.key !== "new-code")).map((e) =>
          e.key === "new-code" ? (
            <a key={e.key} className="nav-link new-chat" href="#/code" aria-current={hash === "#/code" ? "page" : undefined}>
              <span className="plus" aria-hidden="true"><Glyph of="+" size={15} /></span> {e.label}
            </a>
          ) : e.run ? (
            <button key={e.key} type="button" className="nav-link as-link" onClick={e.run}>
              <span className="nav-ico" aria-hidden><Glyph of={e.icon} /></span> {e.label}
            </button>
          ) : (
            <a key={e.key} className={`nav-link${e.key === "new-chat" ? " new-chat" : ""}`} href={e.href} aria-current={hash === e.href ? "page" : undefined}>
              <span className={e.icon === "+" ? "plus" : "nav-ico"} aria-hidden="true"><Glyph of={e.icon} href={e.href} {...(e.icon === "+" ? { size: 15 } : {})} /></span> {e.label}
              {e.href === "#/lead" && <LeadBadge />}
              {e.href === "#/tasks" && <RunningCount />}
              {e.href === RESEARCH_HREF && <ResearchCount />}
            </a>
          ),
        )}
        {!editing && pinnedItems.length > 0 && (
          <div className={`nav-pins${pinDrag.dragging ? " reordering" : ""}`} title={t("dragToReorder")}>
            {pinnedItems.map((n) => (
              <a key={n.href} href={n.href} className={`nav-link nav-pin cat-coded${pinDrag.dragging === n.href ? " dragging" : ""}`} style={categoryStyle(n.group, document.documentElement.dataset.light === "1")} aria-current={hash === n.href ? "page" : undefined} {...pinDrag.props(n.href)}>
                {NAV_ICONS[n.href] && <span className="nav-ico" aria-hidden="true"><ToolIcon href={n.href} fallback={NAV_ICONS[n.href]!} /></span>} {n.label}
                {n.href === "#/tasks" && <RunningCount />}
                {n.href === RESEARCH_HREF && <ResearchCount />}
              </a>
            ))}
          </div>
        )}
      </div>}
      <ConversationSearch />

      <div className="sidebar-scroll">
        {!searching && editing && <SidebarEdit onDone={() => setEditing(false)} />}
        {!searching && !editing && <SidebarShortcuts hash={hash} />}
        {!searching && (<>
        <div className="section-head">
          <span>{t("projects")}</span>
          <button type="button" className="icon-btn" aria-label={t("newProject")} onClick={() => setDialog("project")}>
            +
          </button>
        </div>
        {projects.map((p) => {
          const items = listed.filter((c) => c.projectId === p.id);
          const expanded = open[p.id] ?? items.some((c) => c.id === activeId);
          return (
            <div key={p.id}>
              <div className="row project-row">
                <button type="button" className="project-btn grow" aria-expanded={expanded} onClick={() => setOpen({ ...open, [p.id]: !expanded })}>
                  <span aria-hidden="true">{expanded ? "▾" : "▸"}</span> {p.name}
                </button>
                <button type="button" className="icon-btn project-share-btn" aria-label={getLocale() === "he" ? `שיתוף ${p.name}` : `Share ${p.name}`} title={getLocale() === "he" ? "שיתוף הפרויקט" : "Share the project"} onClick={() => setSharing({ id: p.id, name: p.name })}>⇪</button>
              </div>
              {expanded && (
                <div className="project-items">
                  <Button
                    type="button"
                    variant="link"
                    onClick={() => void createConversation({ kind: p.workspace ? "code" : "chat", projectId: p.id }).catch((e: Error) => toast(e.message))}
                  >
                    + {p.workspace ? t("newCode") : t("newChat")}
                  </Button>
                  {items.map((c) => (
                    <ConversationLink key={c.id} c={c} active={c.id === activeId} />
                  ))}
                </div>
              )}
            </div>
          );
        })}

        {sharing && <Suspense fallback={null}><ProjectShare projectId={sharing.id} name={sharing.name} onClose={() => setSharing(null)} /></Suspense>}
        <div className="section-head">
          <span>{t("recents")}</span>
        </div>
        {loose.length === 0 && <p className="muted" style={{ padding: "0 12px" }}>{t("noConversations")}</p>}
        {/* Hundreds of conversations drew on every list refresh; the first ones, the open one and "show more" (list-window.ts). */}
        <WindowedRows items={loose} keep={(c) => c.id === activeId} moreClassName="side-more" render={(c) => <ConversationLink key={c.id} c={c} active={c.id === activeId} />} />
        {byRoutine.length > 0 && (
          <details className="side-routines" open={byRoutine.some((c) => c.id === activeId) || undefined}>
            <summary className="section-head"><span>{getLocale() === "he" ? `משגרות (${byRoutine.length})` : `From routines (${byRoutine.length})`}</span></summary>
            {byRoutine.map((c) => (
              <ConversationLink key={c.id} c={c} active={c.id === activeId} />
            ))}
          </details>
        )}
        {tests.length > 0 && <TestChatsSection chats={tests} activeId={activeId} />}
        <TaskRunsSection activeId={activeId} library={conversations} />
        {archived.length > 0 && (
          <a className="nav-link side-archived muted" href="#/archived" aria-current={hash === "#/archived" ? "page" : undefined}>
            🗄 {getLocale() === "he" ? `צ'אטים בארכיון (${archived.length})` : `Archived chats (${archived.length})`}
          </a>
        )}
        </>)}
      </div>

      <div className="sidebar-foot">
      <div className="foot-row">
        <AccountButton />
        <button type="button" className={`icon-btn foot-btn${editing ? " on" : ""}`} title={getLocale() === "he" ? "עריכת התפריט" : "Edit the menu"} aria-label={getLocale() === "he" ? "עריכת התפריט" : "Edit the menu"} aria-pressed={editing} onClick={() => setEditing(!editing)}>
          <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true"><path d="M3 15l.7-3.2L12.2 3.3a1.4 1.4 0 0 1 2 0l.5.5a1.4 1.4 0 0 1 0 2L6.2 14.3z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" fill="none" /></svg>
        </button>
        <a className="icon-btn foot-btn" href="#/updates" title={t("updatesNav")} aria-label={t("updatesNav")}>⬆{newVersion && <span className="update-dot" aria-hidden="true">●</span>}</a>
        <button type="button" className="icon-btn foot-btn" title={t("language")} aria-label={t("language")} onClick={() => { void switchLocale(getLocale() === "he" ? "en" : "he").then(onLocale); }}>{getLocale() === "he" ? "EN" : "ע"}</button>
        <a className="icon-btn foot-btn" href="#/settings" title={t("settings")} aria-label={t("settings")} aria-current={hash.startsWith("#/settings") ? "page" : undefined}>⚙</a>
      </div>
      <div className={`brand small-brand${online === false ? " off" : ""}`}>
        <BrandMark size={28} className="knot" />
        <span>{branding.productName}<small dir="ltr"><span style={{ color: online ? "var(--good)" : "var(--bad)" }}>●</span> {online !== null && <span className="side-state">{online ? (getLocale() === "he" ? "מחובר · " : "Connected · ") : getLocale() === "he" ? "לא מחובר · " : "Offline · "}</span>}{location.host} · {version}</small></span>
      </div>

        {appHome() && (
          // Inside the Android app: the chat with a model on the phone itself.
          <Button type="button" onClick={() => (location.href = `${appHome()!.replace(/\/$/, "")}/local.html?chat=1`)}>
            {t("phoneChat")}
          </Button>
        )}
        {appHome() && (
          // Inside the Android app: back to its list of computers, without reconnecting.
          <Button type="button" onClick={() => (location.href = `${appHome()!.replace(/\/$/, "")}/?switch=1`)}>
            {t("switchComputer")}
          </Button>
        )}
        {(appHome() || isRemote()) && (
          <Button type="button" className="danger" onClick={() => confirm(t("disconnectSure")) && disconnectComputer()}>
            {t("disconnectComputer")}
          </Button>
        )}
        {appHome() && (
          // The app's own update check lives on its home screen.
          <Button type="button" onClick={() => (location.href = `${appHome()!.replace(/\/$/, "")}/?switch=1&update=1`)}>
            {t("appUpdates")}
          </Button>
        )}
      </div>
      {dialog && <NewDialog kind={dialog} onClose={() => setDialog(null)} />}
    </nav>
  );
}

let searchQuery = "";
const searchListeners = new Set<(q: string) => void>();
/** @returns Whether the sidebar's search box has text (then it shows results instead of lists). */
function useSearching(): boolean {
  const [q, setQ] = useState(searchQuery);
  useEffect(() => {
    searchListeners.add(setQ);
    return () => void searchListeners.delete(setQ);
  }, []);
  return !!q.trim();
}

interface Hit { id: string; title: string; updatedAt: string; kind: string; snippet: string; role: string }
interface KnowledgeHit { base: string; source: string; page: number; text: string }
interface DayHit { kind: string; day: string; t: number; title: string; snippet: string }
interface Results { chats: Hit[]; knowledge: KnowledgeHit[]; day: DayHit[] }

/** One search, from the sidebar: chats, knowledge bases, and "My day" with meetings. */
function ConversationSearch() {
  const [q, setQ] = useState(searchQuery);
  const [r, setR] = useState<Results | null>(null);
  useEffect(() => {
    searchQuery = q;
    for (const l of searchListeners) l(q);
    if (!q.trim()) return setR(null);
    const id = setTimeout(() => void api<Results>(`/api/search?q=${encodeURIComponent(q)}`).then(setR, () => setR({ chats: [], knowledge: [], day: [] })), 250);
    return () => clearTimeout(id);
  }, [q]);
  const none = r && !r.chats.length && !r.knowledge.length && !r.day.length;
  return (
    <div className="conv-search">
      <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("searchChats")} aria-label={t("searchChats")} onKeyDown={(e) => e.key === "Escape" && setQ("")} />
      {r && (
        <div className="conv-hits">
          {none && <p className="muted small">{t("searchNone")}</p>}
          {r.chats.length > 0 && <span className="conv-hits-head">{t("searchInChats")}</span>}
          {r.chats.map((h) => (
            <a key={h.id} className="conv-hit" href={`#/c/${h.id}`}>
              <span className="conv-hit-title" dir="auto">{h.kind === "code" ? "</> " : ""}{h.title}</span>
              <span className="muted small" dir="auto">{h.snippet}</span>
            </a>
          ))}
          {r.knowledge.length > 0 && <span className="conv-hits-head">{t("knowledgeNav")}</span>}
          {r.knowledge.map((h, i) => (
            <a key={`k${i}`} className="conv-hit" href="#/knowledge">
              <span className="conv-hit-title" dir="auto">{h.source}{/^https?:/.test(h.source) ? "" : `, p. ${h.page}`}</span>
              <span className="muted small" dir="auto">{h.text}</span>
            </a>
          ))}
          {r.day.length > 0 && <span className="conv-hits-head">{t("dayNav")}</span>}
          {r.day.map((h, i) => (
            <a key={`d${i}`} className="conv-hit" href="#/day">
              <span className="conv-hit-title" dir="auto">{h.title}</span>
              <span className="muted small" dir="auto">{h.day} · {h.snippet}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  );
}

const SIDE_MIN = 200;
const SIDE_MAX = 520;

/** Sets the sidebar's width (kept for next time). */
function setSideWidth(px: number | null) {
  if (px === null) document.documentElement.style.removeProperty("--side-w");
  else document.documentElement.style.setProperty("--side-w", `${Math.round(px)}px`);
}
try {
  const saved = Number(localStorage.getItem("kesher.sideWidth"));
  if (saved >= SIDE_MIN && saved <= SIDE_MAX) setSideWidth(saved);
} catch {
  // the usual width
}

/**
 * The sidebar's edge, dragged with the mouse to make it wider or narrower (200-520 px, kept for next time);
 * double-click or Home puts back the usual width; arrow keys move it too.
 */
/** How many chats are working or waiting for you, beside the Tasks link (t128). */
function RunningCount() {
  const n = Object.keys(useActivity()).length;
  if (!n) return null;
  return <span className="nav-count" aria-label={getLocale() === "he" ? `${n} עובדים עכשיו` : `${n} working now`}>{n}</span>;
}

/** How many research prompts wait to be sent to Gemini, beside the Research entry (research-waiting.ts). */
function ResearchCount() {
  const n = useResearchWaiting();
  if (!n) return null;
  return <span className="nav-count" aria-label={getLocale() === "he" ? `${n} מחקרים מחכים ל-Gemini` : `${n} prompts waiting for Gemini`}>{n}</span>;
}

function SidebarGrip() {
  const save = (px: number | null) => {
    setSideWidth(px);
    try {
      if (px === null) localStorage.removeItem("kesher.sideWidth");
      else localStorage.setItem("kesher.sideWidth", String(Math.round(px)));
    } catch {
      // only for this visit
    }
  };
  const width = () => (document.querySelector(".sidebar") as HTMLElement | null)?.getBoundingClientRect().width ?? 264;
  // The sidebar is at the start of the row: on the right in a right-to-left page.
  const sign = () => (getComputedStyle(document.documentElement).direction === "rtl" ? -1 : 1);
  const start = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const x0 = e.clientX;
    const w0 = width();
    let last = w0;
    const move = (ev: PointerEvent) => {
      last = Math.min(SIDE_MAX, Math.max(SIDE_MIN, w0 + (ev.clientX - x0) * sign()));
      setSideWidth(last);
    };
    const end = () => {
      removeEventListener("pointermove", move);
      removeEventListener("pointerup", end);
      document.body.style.removeProperty("cursor");
      save(last);
    };
    document.body.style.cursor = "col-resize";
    addEventListener("pointermove", move);
    addEventListener("pointerup", end);
  };
  return (
    <div
      className="sidebar-grip"
      role="separator"
      aria-orientation="vertical"
      aria-valuenow={Math.round(width())}
      aria-valuemin={SIDE_MIN}
      aria-valuemax={SIDE_MAX}
      // NVDA read only "50" (a percent of the range); the width in words instead (NVDA pass, t50).
      aria-valuetext={getLocale() === "he" ? `רוחב ${Math.round(width())} פיקסלים` : `${Math.round(width())} pixels wide`}
      aria-label={getLocale() === "he" ? "שינוי רוחב סרגל הצד" : "Resize the sidebar"}
      tabIndex={0}
      onPointerDown={start}
      onDoubleClick={() => save(null)}
      onKeyDown={(e) => {
        if (e.key === "Home") return save(null);
        const step = e.key === "ArrowRight" ? 16 : e.key === "ArrowLeft" ? -16 : 0;
        if (step) save(Math.min(SIDE_MAX, Math.max(SIDE_MIN, width() + step * sign())));
      }}
    />
  );
}
