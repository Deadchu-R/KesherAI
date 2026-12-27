import { openPalette } from "./CommandPalette";
import { useParts } from "./parts";
import { useEffect, useState } from "react";
import { Menu, MenuItem } from "./ui/Menu";
import { useAppMenu } from "./AppMenu";
import { EditMenuDialog, MoreItems, wideMenu } from "./MoreMenu";
import { api, appHome, isRemote } from "./api";
import { getLocale, t } from "./i18n";
import { ComputerHub } from "./ComputerHub";
import { ComputerTabs } from "./ComputerTabs";
import { InboxBell } from "./pages/InboxBell";
import { DesignAssistant } from "./DesignAssistant";
import { UpdateButton } from "./UpdateButton";
import { PhoneSettings } from "./PhoneSettings";
import { ComputersDialog } from "./ComputersMenu";
import { IconButton } from "./ui/IconButton";

/**
 * The bar across the top of the window, laid out like Claude's: on the
 * sidebar side a menu, the sidebar toggle, back/forward and a Chat / Code
 * switch; then the page's title (pages put theirs into `#appbar-title`
 * with a portal), and at the end whether this computer is reachable.
 */

const Icon = {
  menu: (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M3 5h12M3 9h12M3 13h8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" fill="none" /></svg>
  ),
  sidebar: (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><rect x="2.5" y="3.5" width="13" height="11" rx="2.2" stroke="currentColor" strokeWidth="1.5" fill="none" /><path d="M7 3.5v11" stroke="currentColor" strokeWidth="1.5" /></svg>
  ),
  back: (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="dir-icon"><path d="M11 4 6 9l5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>
  ),
  forward: (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" className="dir-icon"><path d="m7 4 5 5-5 5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>
  ),
  chat: (
    <svg width="17" height="17" viewBox="0 0 18 18" aria-hidden="true"><path d="M3.5 4.5h11v7h-6l-3 2.5v-2.5h-2z" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" fill="none" /></svg>
  ),
  code: (
    <svg width="17" height="17" viewBox="0 0 18 18" aria-hidden="true"><path d="M6.5 5 3 9l3.5 4M11.5 5 15 9l-3.5 4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg>
  ),
  home: (
    <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><path d="M2.5 8.5 9 3l6.5 5.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" fill="none" /><path d="M4.5 7.5V15h3.5v-4h2v4h3.5V7.5" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" fill="none" /></svg>
  ),
  computer: (
    <svg width="20" height="18" viewBox="0 0 20 18" aria-hidden="true"><rect x="3.5" y="3" width="13" height="9" rx="1.5" stroke="currentColor" strokeWidth="1.5" fill="none" /><path d="M1.5 15h17" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
  ),
};

/** The bar title of each page, by the first part of its route (pages with their own heading hide it). */
const PAGE_TITLES: Record<string, Parameters<typeof t>[0]> = {
  apps: "allTools", bank: "bankNav", batch: "batchNav", browser: "browserNav", canvas: "canvasNav",
  "chat-reports": "chatReportsNav", code: "codeSide", community: "communityNav", companion: "companionNav", compare: "compareNav",
  connections: "customizeNav", day: "dayNav", design: "designNav", docs: "docsNav", downloads: "downloads", games: "gamesNav",
  godot: "godotNav", health: "healthNav", ideas: "ideasNav", images: "images", inbox: "inboxNav", knowledge: "knowledgeNav",
  lead: "leadChat", libraries: "librariesNav", logs: "logsNav", memory: "memoryNav", "mini-apps": "miniAppsNav", models: "models",
  nodes: "nodesNav", pages: "docsNav", parts: "customizeNav", personas: "personasNav", pipelines: "pipelinesNav", plugins: "customizeNav",
  prompts: "promptsNav", remote: "remoteNav", research: "researchNav", runs: "runsNav", scheduled: "scheduledNav", "self-work": "selfWorkNav",
  settings: "settings", sheets: "sheetsNav", slides: "slidesNav", stremio: "stremioNav", study: "studyNav", "task-inbox": "taskInboxNav",
  tasks: "tasksNav", training: "trainingNav", translate: "translateNav", travel: "travelNav", unity: "unityNav", unreal: "unrealNav",
  updates: "updatesNav", usage: "usageNav", watch: "watchNav",
};

/**
 * In the phone app: the one "where it runs" control. Here it is the computer; the other choices open the app's own
 * screens (its home, its chat with a model on the phone, and the Kesher Cloud hub).
 */
function WhereMenu({ home, hubUrl }: { home: string; hubUrl: string }) {
  const he = getLocale() === "he";
  const app = home.replace(/\/$/, "");
  const label = he ? "איפה זה רץ" : "Where it runs";
  const here = he ? "מחשב" : "Computer";
  return (
    <Menu
      className="appbar-menu bar-where"
      popClassName="bar-pop"
      triggerClassName="bar-where-btn"
      aria-label={`${label}: ${here}`}
      title={label}
      trigger={<>{here}<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="m2 3.5 3 3 3-3" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" fill="none" /></svg></>}
    >
      <MenuItem icon="🖥" checked kind="radio" href="#/">{here}</MenuItem>
      <MenuItem icon="📱" href={`${app}/local.html`}>{he ? "טלפון" : "Phone"}</MenuItem>
      <MenuItem icon="💬" href={`${app}/local.html?chat=1`}>{t("phoneChat")}</MenuItem>
      <MenuItem icon="☁" href={`${app}/cloud.html${hubUrl ? `?hub=${encodeURIComponent(hubUrl)}` : ""}`}>{he ? "ענן" : "Cloud"}</MenuItem>
    </Menu>
  );
}

/** Opens the "new code session" dialog the sidebar owns. */
export const NEW_CODE_EVENT = "kesher:new-code";

/**
 * @param props.hash - Current route.
 * @param props.online - Whether the KesherAI server answers.
 * @param props.sidebarOpen - Whether the sidebar is shown.
 * @param props.onSidebar - Toggles the sidebar.
 * @param props.onLocale - Called after the language changes.
 */
export function AppBar({ hash, online, sidebarOpen, onSidebar, onLocale }: { hash: string; online: boolean | null; sidebarOpen: boolean; onSidebar: () => void; onLocale: () => void }) {
  const [menu, setMenu] = useState(false);
  // The menu's ✏ (the phone has no sidebar on screen, so the edit list opens as a dialog).
  const [editMenu, setEditMenu] = useState(false);
  // The Computers menu (one list for every chat: switch, disconnect).
  const [computers, setComputers] = useState(false);
  const app = useAppMenu();
  const { simple } = useParts();
  const [host, setHost] = useState("");

  // The phone app's ☁ Cloud tab opens this PC's hub (its address goes along, so the app remembers it for when the PC is off).
  const [hubUrl, setHubUrl] = useState("");
  useEffect(() => {
    api<{ name?: string }>("/api/remote/links").then((r) => setHost(r.name ?? ""), () => undefined);
    if (appHome()) api<{ url?: string }>("/api/hub").then((r) => setHubUrl(r.url ?? ""), () => undefined);
  }, []);
  useEffect(() => {
    setMenu(false);
  }, [hash]);

  const titleKey = PAGE_TITLES[hash.split(/[/?]/)[1] ?? ""];
  const pageTitle = titleKey ? t(titleKey) : "";
  // Connected from the phone: on a narrow screen more of the bar moves into the menu (styles.css).
  const away = Boolean(appHome()) || isRemote();
  const inCode = hash === "#/code" || (hash.startsWith("#/c/") && document.querySelector("[data-conv-kind='code']") !== null);
  const status = online === null ? t("barChecking") : online ? t("computerOn", { name: host || location.hostname }) : t("serverOffline");

  return (
    <header className={away ? "appbar away" : "appbar"}>
      <div className="appbar-start">
        <Menu
          className="appbar-menu"
          popClassName={wideMenu() ? "bar-pop more-pop" : "bar-pop"}
          triggerClassName="bar-btn"
          aria-label={t("menu")}
          open={menu}
          onOpenChange={(o) => {
            // One menu at a time: on a phone the sidebar covers the screen.
            if (o && sidebarOpen && matchMedia("(max-width: 760px)").matches) onSidebar();
            setMenu(o);
          }}
          trigger={Icon.menu}
        >
          {/* In a chat on a phone, and in remote, these leave the bar (the title needs the room) and are reached from here. */}
          {away && <MenuItem className="bar-moved" icon="🏠" href="#/">{getLocale() === "he" ? "בית" : "Home"}</MenuItem>}
          {away && !simple && <MenuItem className="bar-moved" icon="⌨" href="#/code">{t("codeSide")}</MenuItem>}
          <MenuItem className="bar-moved" icon="🔍" onSelect={openPalette}>{getLocale() === "he" ? "חיפוש ופקודות" : "Search and commands"}</MenuItem>
          <MenuItem className="bar-moved" icon="🎨" onSelect={() => document.querySelector<HTMLButtonElement>(".design-btn")?.click()}>{getLocale() === "he" ? "עיצוב ותפריט" : "Design and menu"}</MenuItem>
          <MenuItem className="bar-moved" icon="▤" onSelect={onSidebar}>{t("toggleSidebar")}</MenuItem>
          <MoreItems app={app} host={host} online={online} onEdit={() => setEditMenu(true)} onComputers={() => setComputers(true)} onLocale={onLocale} />
        </Menu>
        <PhoneSettings onLocale={onLocale} />
        <IconButton data-slide-menu data-pad="≡" className="bar-btn side-btn" aria-label={t("toggleSidebar")} aria-pressed={sidebarOpen} title={t("toggleSidebar")} onClick={() => { setMenu(false); onSidebar(); }}>
          {Icon.sidebar}
        </IconButton>
        <IconButton data-pad="B" className="bar-btn hist" aria-label={t("back")} title={t("back")} onClick={() => history.back()}>{Icon.back}</IconButton>
        <IconButton className="bar-btn hist" aria-label={t("forward")} title={t("forward")} onClick={() => history.forward()}>{Icon.forward}</IconButton>
        {appHome() && <WhereMenu home={appHome()!} hubUrl={hubUrl} />}
        {/* Home, from every screen (computer, remote and phone). */}
        <a href="#/" className="bar-btn appbar-home" aria-label={getLocale() === "he" ? "בית" : "Home"} title={getLocale() === "he" ? "בית" : "Home"} aria-current={hash === "#/" || hash === "" ? "page" : undefined}>{Icon.home}</a>
        <div className="bar-seg" role="group" aria-label={t("chatOrCode")}>
          <a href="#/" className={!inCode ? "on" : ""} aria-label={t("chatSide")} title={t("chatSide")}>{Icon.chat}</a>
          {/* Code, like the Claude app's Code side: its own start screen, the folder chosen in the message box (no dialog). */}
          {!simple && <a href="#/code" className={inCode ? "on" : ""} aria-label={t("codeSide")} title={t("codeSide")}>{Icon.code}</a>}
        </div>
      </div>
      <div className="appbar-main">
        <div className="appbar-title">
          {pageTitle && <span className="bar-page">{pageTitle}</span>}
          {/* Pages render their own title here with a portal; React leaves this element's children to them. */}
          <div id="appbar-title" className="appbar-slot" />
        </div>
        {/* On a phone the open tabs' counter goes here (PageTabs, with a portal), as Chrome's square beside the menu. */}
        <div id="appbar-tabs" className="appbar-slot" />
        <IconButton data-pad="Y" className="bar-btn palette-btn" aria-label={getLocale() === "he" ? "חיפוש ופקודות (Ctrl+K)" : "Search and commands (Ctrl+K)"} title={getLocale() === "he" ? "חיפוש ופקודות (Ctrl+K)" : "Search and commands (Ctrl+K)"} onClick={openPalette}>
          <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true"><circle cx="7.5" cy="7.5" r="4.8" stroke="currentColor" strokeWidth="1.6" fill="none" /><path d="M11.2 11.2 15 15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" /></svg>
        </IconButton>
        <ComputerTabs host={host} />
        <UpdateButton />
        <DesignAssistant />
        <InboxBell />
        <ComputerHub online={online} status={status} icon={Icon.computer} />
      </div>
      {editMenu && <EditMenuDialog onClose={() => setEditMenu(false)} />}
      {computers && <ComputersDialog onClose={() => setComputers(false)} />}
    </header>
  );
}
