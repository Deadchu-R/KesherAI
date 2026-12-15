/**
 * KesherAI's own browser pane: real web pages shown inside the app window, next to a chat, that the
 * model can read and act on while the user watches (like Claude's browser pane).
 *
 * - Each tab is a `WebContentsView` in the storage of its browser instance (pane-tabs.ts: the default instance is
 *   "persist:kesher-browser", others "persist:kesher-browser-<id>", each with its own cookies and sign-ins): it never
 *   shares cookies or storage with KesherAI's own pages, and has no preload, no Node, sandboxed.
 * - Tabs are the user's or the model's (pane-tabs.ts). The model's open in the background, its commands act only on
 *   its own tabs, and only its tabs get a debugger (never on Google's sign-in pages). The user's tabs get none, so a
 *   sign-in there looks like a plain browser; the phone's live view uses the app's own captures and input.
 * - The web UI draws the address bar and tabs, and tells this file where the page area is
 *   (`setBounds`); the view is laid over that area. Nothing is shown while the area is hidden.
 * - The model's commands (tabs, open, read, click, type, screenshot) are the same as the browser
 *   extension's, and run the same page helpers (browser-extension/page.js), so both act alike.
 * - Never: KesherAI's own address, files on the computer, downloads (refused, the user is told),
 *   camera / microphone / location (refused).
 * - Private tabs (`openPrivate`): a fresh in-memory partition per private window, third-party cookies dropped, cleared
 *   when its last tab closes (private-session.ts); the web UI marks them "פרטי / Private".
 * - The pane lives without the app window (Roee, 29.11 22:52): the phone's remote browser and the model's tools start
 *   it on the PC in the background (`--headless`, the window in the tray or minimized, the pane never opened). Tabs not
 *   on the computer's screen are painted in the background window (background-host.ts); the app window takes the same
 *   tabs when it opens (`attachWindow`).
 */
import { readFileSync, existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { BaseWindow, type BrowserWindow, WebContentsView, session, shell } from "electron";
import type { CdpTransport } from "@kesher/core";
import { randomBytes } from "node:crypto";
import { chromeUserAgent, cleanClientHints, googleSignInUserAgent } from "./user-agent.js";
import { DEFAULT_INSTANCE, InstanceStore, TabBook, instancePartition, isGoogleSignIn, mayAttachDebugger, type BrowserInstance, type TabOwner } from "./pane-tabs.js";
import { PrivateSessions, isPrivatePartition, isThirdParty, privatePartition, privateUrl } from "./private-session.js";
import { FrameMemo } from "./frame-blank.js";
import { BackgroundHost, type HostMode, type HostSize } from "./background-host.js";
import { readInParts } from "./reader-read.js";

/**
 * Where each tab's Chrome DevTools Protocol connection goes (the core's browser bridge, cdp.ts): the model's
 * snapshot, console and network tools use it. A tab whose developer tools the user opens loses it until they close.
 */
export interface PaneCdp {
  attached(tabId: number, transport: CdpTransport, painted: <T>(fn: () => Promise<T>) => Promise<T>): void;
  detached(tabId: number): void;
}

/** A tab's `webContents.debugger` as a CDP transport. */
function debuggerTransport(wc: Electron.WebContents): CdpTransport {
  return {
    send: (method, params) => wc.debugger.sendCommand(method, params) as Promise<unknown>,
    onEvent: (fn) => {
      const h = (_e: Electron.Event, method: string, params: Record<string, unknown>) => fn(method, params ?? {});
      wc.debugger.on("message", h);
      return () => wc.debugger.off("message", h);
    },
  };
}

export interface PaneTab {
  id: number;
  title: string;
  url: string;
  active: boolean;
  loading: boolean;
  canBack: boolean;
  canForward: boolean;
  /** In a private (in-memory, cleared on close) session. */
  private: boolean;
  /** The user's tab, or the model's (opened in the background, marked 🤖). */
  owner: TabOwner;
  /** The browser instance (profile) the tab is in. */
  instance: string;
  /** The page's icon (a small data: address), if it has one. */
  favicon?: string;
}

/** The pane's state for the web UI and the phone: the tabs and the browser instances. */
export interface PaneState {
  tabs: PaneTab[];
  notice: string;
  instances: { list: BrowserInstance[]; current: string; model: string; reader: string; googleCompat: boolean };
}

interface Tab {
  id: number;
  view: WebContentsView;
  owner: TabOwner;
  instance: string;
  /** The private partition the tab is in; undefined for its instance's storage. */
  partition?: string;
  favicon?: string;
}

/** Where the browser instances are kept (main.ts: a file in the app's data folder). */
export interface InstanceFile {
  load(): unknown;
  save(data: unknown): void;
}

/** Electron's `sendInputEvent` names of the keys the phone sends (core remote-browser.ts KEYS). */
const INPUT_KEYS: Record<string, string> = { Enter: "Enter", Backspace: "Backspace", Tab: "Tab", Escape: "Escape", Delete: "Delete", ArrowLeft: "Left", ArrowUp: "Up", ArrowRight: "Right", ArrowDown: "Down" };

/**
 * The only controls the Gemini research reader may click besides a chat entry, by accessible name (English and Hebrew):
 * the sidebar's menu, "Show more"/"Recent", a message's "Show more"/"Expand" and the "Open" of a finished Deep Research
 * report (it only shows the report's panel). The same names as core's gemini-reader.ts (MENU_BUTTON, MORE_CHATS,
 * RECENT_HEADER, EXPAND_TEXT, OPEN_REPORT). Never the prompt box, a send button, "Start research" or an export.
 */
const READER_CLICKS = String(/^(?:main menu|expand menu|open menu|show menu|open sidebar|expand sidebar|menu|תפריט ראשי|הרחבת התפריט|הרחב(?:ת)? (?:את )?התפריט|פתיחת התפריט|פתח(?:ת)? (?:את )?התפריט|תפריט|show more|show more chats|more chats|הצגת עוד|הצג עוד|עוד צ'אטים|הצגת צ'אטים נוספים|recent|recent chats|אחרונים|לאחרונה|צ'אטים אחרונים|expand|expand text|show full text|הרחבה|הרחב|הצגת הטקסט המלא|open|open report|open document|show report|view report|פתיחה|פתח|פתיחת הדוח|הצגת הדוח)$/i);

/** The size a background tab (the model's, or one the phone looks at) is laid out at. */
const BACKGROUND = { width: 1280, height: 800 };

/** The page helpers shared with the extension (readPage, clickRef, typeRef), as source text. */
function pageHelpers(): string {
  const resources = (process as { resourcesPath?: string }).resourcesPath;
  const file = [resources && join(resources, "browser-extension", "page.js"), resolve(import.meta.dirname, "../../browser-extension/page.js")].find(
    (p): p is string => !!p && existsSync(p),
  );
  if (!file) throw new Error("The browser pane's page helpers are missing from this copy of KesherAI.");
  return readFileSync(file, "utf8");
}

/** Whether the pane may open an address: web pages only, never KesherAI itself. */
export function paneAllows(url: string, ownPort: number): boolean {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return url === "about:blank";
  // KesherAI's port on any host name: `*.localhost` resolves to this computer and counts as local (no token), and with
  // remote on the server also answers on the computer's other addresses (security scan 169). A web site that happens
  // to use the same port is the price.
  return Number(u.port || (u.protocol === "https:" ? 443 : 80)) !== ownPort;
}

/** Turns what the user typed in the address bar into an address (a search when it is not one). */
export function addressFrom(text: string): string {
  const t = text.trim();
  if (/^https?:\/\//i.test(t) || t === "about:blank") return t;
  if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(t)) return `http://${t}`;
  if (/^[^\s/]+\.[a-z]{2,}(:\d+)?(\/\S*)?$/i.test(t)) return `https://${t}`;
  return `https://duckduckgo.com/?q=${encodeURIComponent(t)}`;
}

/**
 * The social reader's page script (`socialRead`): a visible password or payment-card field stops it (`{ blocked }`);
 * otherwise it returns the visible caption and location tags only. It never reads a field's value.
 */
const SOCIAL_READ_SCRIPT = `(() => {
  const vis = (el) => { const r = el.getBoundingClientRect(); const s = getComputedStyle(el); return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && s.display !== "none"; };
  const secret = (el) => {
    const type = (el.getAttribute("type") || "").toLowerCase();
    const ac = (el.getAttribute("autocomplete") || "").toLowerCase();
    if (type === "password" || ac.includes("password") || ac === "one-time-code") return "password";
    const words = [el.getAttribute("name"), el.id, el.getAttribute("aria-label"), el.getAttribute("placeholder")].join(" ");
    if (ac.startsWith("cc-") || /card.?num|cc.?num|cvv|cvc|security.?code|expir/i.test(words)) return "card";
    return undefined;
  };
  for (const el of document.querySelectorAll("input, textarea")) {
    if (!vis(el)) continue;
    const kind = secret(el);
    if (kind) return { blocked: kind };
  }
  const text = (el) => (el.innerText || "").trim();
  const locations = [];
  for (const el of document.querySelectorAll('a[href*="/explore/locations/"], a[href*="/place/"], a[href*="/places/"], [data-e2e*="location"], [data-e2e*="poi"]')) {
    const t = vis(el) ? text(el) : "";
    if (t && t.length <= 120) locations.push(t);
  }
  const caps = [];
  for (const el of document.querySelectorAll('h1, figcaption, [data-e2e="browse-video-desc"], [data-e2e="video-desc"], [data-testid="tweetText"], [data-ad-preview="message"], #description-inline-expander')) {
    const t = vis(el) ? text(el) : "";
    if (t) caps.push(t);
  }
  return { caption: [...new Set(caps)].join("\\n\\n").slice(0, 8000), locations: locations.slice(0, 40) };
})()`;

/** The browser pane of one window: its tabs, where they are drawn, and the model's commands (see the top of this file). */
export class BrowserPane {
  private tabs: Tab[] = [];
  /** Who each tab is for, which one is in front and the model's current tab (pane-tabs.ts). */
  private book = new TabBook();
  /** The instance new user tabs open in when no tab is in front. */
  private chosen = DEFAULT_INSTANCE;
  private instances: InstanceStore;
  /** The sessions already given the pane's rules, by partition. */
  private guarded = new Set<string>();
  /** The tab the phone looks at while it is not on the computer's screen (kept painted off screen), or 0. */
  private parkedId = 0;
  /** The last picture sent to the phone's live view (an unchanged page is not encoded again). */
  private readonly frameMemo = new FrameMemo();
  private bounds: Electron.Rectangle | null = null;
  private helpers: string | undefined;
  /** The research reader's driven tabs, each with the timer that closes it when forgotten. */
  private readonly readerTabs = new Map<number, NodeJS.Timeout>();
  /** The off-screen window that paints tabs not on the computer's screen (background-host.ts). */
  private host: BackgroundHost<HostWin>;

  /**
   * @param win - The app window the pane is drawn in (undefined: none yet; see `attachWindow`).
   * @param ownPort - KesherAI's own port (never opened in the pane).
   * @param changed - Called with the tabs whenever something changes (for the web UI).
   * @param cdp - Gets each tab's CDP connection (the model's snapshot, console and network tools; its tabs only).
   * @param file - Where the browser instances are kept.
   * @param log - Lines for the main log (`[remote-browser]`: the background window's create and close).
   */
  constructor(
    private win: BrowserWindow | undefined,
    private ownPort: number,
    private changed: (tabs: PaneTab[]) => void,
    private cdp?: PaneCdp,
    private file?: InstanceFile,
    private log?: (line: string) => void,
  ) {
    this.host = new BackgroundHost<HostWin>({
      create: makeHostWindow,
      viewing: () => this.parkedId !== 0,
      log: (line) => this.log?.(line),
      closed: () => this.idleClosed(),
    });
    let saved: unknown;
    try {
      saved = file?.load();
    } catch {
      saved = undefined;
    }
    this.instances = InstanceStore.load(saved);
    this.sessionOf(DEFAULT_INSTANCE);
  }

  /** The active tab (the one in front). */
  private get active(): number {
    return this.book.active;
  }

  /** An instance's session, with the pane's rules (given once). */
  private sessionOf(instance: string): Electron.Session {
    const partition = instancePartition(this.instances.has(instance) ? instance : DEFAULT_INSTANCE);
    const ses = session.fromPartition(partition);
    if (!this.guarded.has(partition)) {
      this.guarded.add(partition);
      this.guardSession(ses);
    }
    return ses;
  }

  /** The open private partitions, to clear each one when its last tab closes. */
  private privates = new PrivateSessions();

  /** The plain Chrome user agent of this Chromium (user-agent.ts), the same in every instance. */
  private chromeUa = "";

  /**
   * The same rules in every session of the pane: a Chrome user agent with client hints that match it, no permissions,
   * no downloads (the user is told).
   *
   * @param thirdParty - For a private session: whether a request is third-party (its cookies are neither sent nor kept).
   */
  private guardSession(ses: Electron.Session, thirdParty?: (d: { url: string; resourceType: string; webContents?: Electron.WebContents }) => boolean): void {
    // A plain Chrome user agent (no "Electron/…"), so Google and similar sites let the user sign in (user-agent.ts).
    this.chromeUa ||= chromeUserAgent(ses.getUserAgent());
    ses.setUserAgent(this.chromeUa);
    // One listener per session (Electron keeps only the last): the client hints, and a private session's cookies.
    ses.webRequest.onBeforeSendHeaders((d, callback) => {
      let headers = cleanClientHints(d.requestHeaders);
      if (thirdParty?.(d)) headers = Object.fromEntries(Object.entries(headers).filter(([k]) => k.toLowerCase() !== "cookie"));
      callback(headers === d.requestHeaders ? {} : { requestHeaders: headers });
    });
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on("will-download", (event, item) => {
      event.preventDefault();
      this.notice = `A download was stopped: ${item.getFilename()}. KesherAI's browser does not download files.`;
      this.emit();
    });
  }

  /**
   * A new private session (see private-session.ts): in memory only, the pane's rules, and no third-party cookies
   * (a request to another site than the tab's page neither sends nor keeps cookies; page navigations are first-party).
   */
  private privateSession(): string {
    const partition = privatePartition();
    const ses = session.fromPartition(partition, { cache: false });
    const third = (d: { url: string; resourceType: string; webContents?: Electron.WebContents }) =>
      d.resourceType !== "mainFrame" && isThirdParty(d.url, d.webContents && !d.webContents.isDestroyed() ? d.webContents.getURL() : undefined);
    this.guardSession(ses, third);
    ses.webRequest.onHeadersReceived((d, callback) => {
      if (!third(d) || !d.responseHeaders) return callback({});
      callback({ responseHeaders: Object.fromEntries(Object.entries(d.responseHeaders).filter(([k]) => k.toLowerCase() !== "set-cookie")) });
    });
    return partition;
  }

  /** A short message for the web UI (a stopped download). */
  notice = "";

  /** The tabs, for the web UI and the phone. */
  list(): PaneTab[] {
    return this.tabs.map((t) => {
      const wc = t.view.webContents;
      return {
        owner: t.owner,
        instance: t.instance,
        ...(t.favicon ? { favicon: t.favicon } : {}),
        id: t.id,
        title: wc.getTitle() || "New tab",
        url: wc.getURL(),
        active: t.id === this.active,
        loading: wc.isLoading(),
        canBack: wc.navigationHistory.canGoBack(),
        canForward: wc.navigationHistory.canGoForward(),
        private: !!t.partition,
      };
    });
  }

  /** The tabs and the browser instances, for the web UI and the phone. */
  state(): PaneState {
    return {
      tabs: this.list(),
      notice: this.notice,
      instances: { list: this.instances.list(), current: this.currentInstance(), model: this.instances.usedBy("model"), reader: this.instances.usedBy("reader"), googleCompat: this.instances.googleCompat },
    };
  }

  /** The instance of the tab in front (new user tabs open there), or the one last chosen. */
  currentInstance(): string {
    const front = this.tabs.find((x) => x.id === this.active);
    return front && !front.partition ? front.instance : this.instances.has(this.chosen) ? this.chosen : DEFAULT_INSTANCE;
  }

  private emit(): void {
    this.changed(this.list());
  }

  private tab(id?: unknown): Tab {
    const t = typeof id === "number" ? this.tabs.find((x) => x.id === id) : this.tabs.find((x) => x.id === this.active);
    if (!t) throw new Error(typeof id === "number" ? `There is no tab ${id}.` : "No tab is open in KesherAI's browser.");
    return t;
  }

  /** The model's tab a command means (pane-tabs.ts `agentTarget`): one of its own, never the user's. */
  private agentTab(id?: unknown): Tab {
    const target = this.book.agentTarget(typeof id === "number" ? id : undefined);
    if (target === undefined) throw new Error("You have no tab open in KesherAI's browser yet: open a page with browser_open (it opens in your own tab, in the background).");
    return this.tab(target);
  }

  /** Where the web UI shows the page (window coordinates), or null to hide it. */
  setBounds(b: Electron.Rectangle | null): void {
    this.bounds = b && b.width > 20 && b.height > 20 ? { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) } : null;
    this.layout();
  }

  /**
   * Gives the pane the app window (made after the pane, or again): the tab in front shows there as soon as the web UI
   * opens the pane; the phone's tab moves over from the background window then.
   *
   * @param win - The app window.
   */
  attachWindow(win: BrowserWindow): void {
    this.win = win;
    this.log?.("browser pane attached to the app window");
    const relayout = () => this.layout();
    // Minimized or in the tray, the app window paints nothing: the phone's tab goes to the background window.
    win.on("hide", relayout);
    win.on("show", relayout);
    win.on("minimize", relayout);
    win.on("restore", relayout);
    this.layout();
    this.emit();
  }

  /** The app window closed (the tabs stay, painted in the background window while the phone or the model uses them). */
  detachWindow(): void {
    const win = this.win;
    this.win = undefined;
    this.bounds = null;
    if (win && !win.isDestroyed()) for (const t of this.tabs) if (win.contentView.children.includes(t.view)) win.contentView.removeChildView(t.view);
    this.layout();
  }

  /** The app window, while it is open and on screen (not minimized, not in the tray). */
  private shownWin(): BrowserWindow | undefined {
    const w = this.win;
    return w && !w.isDestroyed() && w.isVisible() && !w.isMinimized() ? w : undefined;
  }

  /** Whether a tab is shown in the app window now. */
  private isShown(t: Tab): boolean {
    const w = this.shownWin();
    return !!w && !!this.bounds && t.id === this.active && w.contentView.children.includes(t.view);
  }

  /** Whether a tab is in the background window now. */
  private inHost(t: Tab): boolean {
    return !!this.host.current?.contentView.children.includes(t.view);
  }

  /** The background window's size: the pane's own while it has one, else {@link BACKGROUND}. */
  private hostSize(): HostSize {
    return this.bounds ? { width: this.bounds.width, height: this.bounds.height } : BACKGROUND;
  }

  private layout(): void {
    const win = this.win && !this.win.isDestroyed() ? this.win : undefined;
    const onScreen = this.shownWin();
    for (const t of this.tabs) {
      const show = !!onScreen && !!this.bounds && t.id === this.active;
      const inHelper = this.inHost(t);
      if (show) {
        if (inHelper) this.host.current!.contentView.removeChildView(t.view);
        if (!onScreen!.contentView.children.includes(t.view)) onScreen!.contentView.addChildView(t.view);
        t.view.setBounds(this.bounds!);
        t.view.setVisible(true);
        continue;
      }
      if (t.id === this.parkedId) {
        if (inHelper) continue;
        if (win?.contentView.children.includes(t.view)) win.contentView.removeChildView(t.view);
        // The tab the phone looks at stays painted in the background window while it is not on the computer's screen.
        const size = this.hostSize();
        this.host.get(size).contentView.addChildView(t.view);
        t.view.setBounds({ x: 0, y: 0, ...size });
        t.view.setVisible(true);
        continue;
      }
      if (win?.contentView.children.includes(t.view)) win.contentView.removeChildView(t.view);
    }
  }

  /**
   * The background window closed for being idle: without the app window, the tabs close too (their pages would only
   * use memory; the sign-ins stay in the instance's storage).
   */
  private idleClosed(): void {
    if (this.win && !this.win.isDestroyed()) return;
    const n = this.tabs.length;
    for (const t of [...this.tabs]) this.close(t.id);
    if (n) this.log?.(`closed ${n} background tab(s) (idle, the app window is not open)`);
  }

  /**
   * Keeps a tab painted for the phone's live view, also while it is not on the computer's screen (or none: 0).
   *
   * @param id - The tab, or 0 to let go.
   */
  park(id = 0): void {
    const old = this.tabs.find((x) => x.id === this.parkedId);
    this.parkedId = id;
    if (old && old.id !== id) {
      if (this.inHost(old)) this.host.current!.contentView.removeChildView(old.view);
      if (!old.view.webContents.isDestroyed()) old.view.webContents.setBackgroundThrottling(true);
    }
    const t = this.tabs.find((x) => x.id === id);
    // The off-screen window counts as hidden to Chromium (window occlusion), and a hidden page stops painting: its
    // captures came back empty, so the phone waited forever ("connecting…", 29.11). With throttling off the page
    // stays visible and keeps painting while the phone looks at it (no debugger needed, invisible to the page).
    if (t && !t.view.webContents.isDestroyed()) t.view.webContents.setBackgroundThrottling(false);
    this.layout();
  }

  /**
   * Opens a new tab at an address: a user's tab in front, a model's tab in the background.
   *
   * @param url - The address (about:blank for an empty tab).
   * @param opts - `owner` (user by default); `instance` (the current one by default; the model's own for its tabs);
   *   `partition`: a private partition from `privateSession` (the tab is counted in it).
   */
  newTab(url = "about:blank", opts: { owner?: TabOwner; instance?: string; partition?: string } = {}): Tab {
    const owner = opts.owner ?? "user";
    const priv = isPrivatePartition(opts.partition) ? opts.partition : undefined;
    const want = opts.instance ?? (owner === "agent" ? this.instances.usedBy("model") : this.currentInstance());
    const instance = this.instances.has(want) ? want : DEFAULT_INSTANCE;
    if (!priv) this.sessionOf(instance);
    const view = new WebContentsView({
      webPreferences: { partition: priv ?? instancePartition(instance), contextIsolation: true, sandbox: true, nodeIntegration: false, webviewTag: false, safeDialogs: true },
    });
    const { tab: info, evicted } = this.book.add(owner, instance, !!priv);
    const tab: Tab = { id: info.id, view, owner, instance, partition: priv };
    if (priv) this.privates.add(priv);
    if (owner === "user" && !priv) this.chosen = instance;
    const wc = view.webContents;
    // Links that open a new window open a new tab here instead (the same owner and session); other schemes (mailto:) go to the system.
    wc.setWindowOpenHandler(({ url: to }) => {
      if (paneAllows(to, this.ownPort)) void this.open(to, undefined, true, priv, owner, instance);
      else if (/^mailto:/i.test(to)) void shell.openExternal(to);
      return { action: "deny" };
    });
    const guard = (event: Electron.Event, to: string) => {
      if (!paneAllows(to, this.ownPort)) event.preventDefault();
    };
    wc.on("will-navigate", guard);
    wc.on("will-redirect", guard);
    wc.on("will-attach-webview", (event) => event.preventDefault());
    wc.on("page-favicon-updated", (_e, icons) => void this.loadFavicon(tab, icons));
    wc.on("did-navigate", (_e, to) => this.googleUserAgent(tab, to));
    for (const ev of ["did-start-loading", "did-stop-loading", "page-title-updated", "did-navigate", "did-navigate-in-page"] as const) wc.on(ev as "did-start-loading", () => this.emit());
    this.tabs.push(tab);
    // Background tabs get a size of their own, so their pages lay out as in a window.
    if (owner === "agent") view.setBounds({ x: 0, y: 0, ...BACKGROUND });
    this.attachDebugger(tab);
    for (const id of evicted) this.close(id);
    this.layout();
    if (url !== "about:blank") void wc.loadURL(url).catch(() => undefined);
    this.emit();
    return tab;
  }

  /**
   * The page's icon as a small data: address (KesherAI's pages load no outside pictures): fetched in the tab's own
   * session, https only, images only, at most 32 KB; no icon otherwise.
   */
  private async loadFavicon(tab: Tab, icons: string[]): Promise<void> {
    const url = icons.find((u) => /^https:\/\//.test(u) && u.length < 2000);
    let icon: string | undefined;
    if (url) {
      try {
        const ses = tab.partition ? session.fromPartition(tab.partition, { cache: false }) : this.sessionOf(tab.instance);
        const r = await ses.fetch(url, { credentials: "omit" } as RequestInit);
        const type = (r.headers.get("content-type") ?? "").split(";")[0]!.trim();
        const buf = Buffer.from(await r.arrayBuffer());
        if (r.ok && /^image\/(png|x-icon|vnd\.microsoft\.icon|gif|jpeg|webp|svg\+xml)$/.test(type) && buf.length <= 32_768) icon = `data:${type};base64,${buf.toString("base64")}`;
      } catch {
        icon = undefined;
      }
    }
    if (tab.view.webContents.isDestroyed()) return;
    tab.favicon = icon;
    this.emit();
  }

  /**
   * Google sign-in compatibility (user-agent.ts `googleSignInUserAgent`, on unless turned off): on Google's sign-in
   * pages the tab shows the Chrome agent without its version, elsewhere the plain Chrome agent. Set after the page
   * navigated (never during a redirect, which Electron would cancel), as Ferdium does.
   */
  private googleUserAgent(tab: Tab, url: string): void {
    const wc = tab.view.webContents;
    const ua = this.instances.googleCompat && isGoogleSignIn(url) ? googleSignInUserAgent(this.chromeUa) : this.chromeUa;
    if (ua && wc.getUserAgent() !== ua) wc.setUserAgent(ua);
  }

  /**
   * Gives the tab's debugger to the core (from its first page on, so its console and network are kept). Chromium allows
   * one debugger per tab: when the user opens the tab's developer tools it is taken, and given back when they close.
   */
  private attachDebugger(tab: Tab): void {
    const cdp = this.cdp;
    // The user's tabs never get a debugger (pane-tabs.ts `mayAttachDebugger`).
    if (!cdp || tab.owner !== "agent") return;
    const wc = tab.view.webContents;
    const attach = () => {
      if (wc.isDestroyed() || wc.debugger.isAttached() || !mayAttachDebugger(tab.owner, wc.getURL())) return;
      try {
        wc.debugger.attach("1.3");
      } catch {
        return; // Taken (developer tools open): the CDP tools say so.
      }
      cdp.attached(tab.id, debuggerTransport(wc), (fn) => this.painted(tab, fn));
    };
    wc.debugger.on("detach", () => cdp.detached(tab.id));
    wc.on("devtools-closed", () => setTimeout(attach, 300));
    // Off before a Google sign-in page loads (Google refuses a sign-in with DevTools attached), back on after it.
    wc.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || mayAttachDebugger(tab.owner, details.url) || !wc.debugger.isAttached()) return;
      try {
        wc.debugger.detach();
      } catch {
        // Already gone.
      }
    });
    wc.on("did-navigate", () => attach());
    wc.on("destroyed", () => cdp.detached(tab.id));
    attach();
  }

  /** Brings a tab to the front. */
  select(id: number): void {
    this.book.select(this.tab(id).id);
    this.layout();
    this.emit();
  }

  /** Closes a tab. */
  close(id: number): void {
    const i = this.tabs.findIndex((t) => t.id === id);
    if (i < 0) return;
    const [t] = this.tabs.splice(i, 1);
    this.book.remove(id);
    if (this.parkedId === id) this.parkedId = 0;
    if (this.win && !this.win.isDestroyed() && this.win.contentView.children.includes(t!.view)) this.win.contentView.removeChildView(t!.view);
    if (this.inHost(t!)) this.host.current!.contentView.removeChildView(t!.view);
    t!.view.webContents.close();
    // The last tab of a private session: its cookies, storage and cache are wiped and the session is no longer referenced.
    if (t!.partition && this.privates.release(t!.partition)) {
      const ses = session.fromPartition(t!.partition, { cache: false });
      void ses.clearStorageData().then(() => ses.clearCache()).catch(() => undefined);
    }
    this.layout();
    this.emit();
  }

  /**
   * Back, forward, reload or stop.
   *
   * @param id - The tab (the one in front when absent).
   */
  nav(what: "back" | "forward" | "reload" | "stop", id?: number): void {
    const t = this.tabs.find((x) => x.id === (id ?? this.active));
    if (!t) return;
    const wc = t.view.webContents;
    if (what === "back") wc.navigationHistory.goBack();
    else if (what === "forward") wc.navigationHistory.goForward();
    else if (what === "reload") wc.reload();
    else wc.stop();
  }

  /**
   * Opens an address (what the user typed, or the model's), in a tab or a new one.
   *
   * @param tabId - The tab (the one in front when absent).
   * @param partition - For a new tab: the private session it opens in (links from a private tab).
   * @param owner - For a new tab: who it is for (a user's tab comes to the front, a model's stays behind).
   * @param instance - For a new tab: its instance.
   * @returns The tab it opened in.
   */
  async open(text: string, tabId?: number, newTab = false, partition?: string, owner: TabOwner = "user", instance?: string): Promise<Tab> {
    const url = addressFrom(text);
    if (!paneAllows(url, this.ownPort)) throw new Error("KesherAI's browser opens web pages only (http and https), not KesherAI itself or files.");
    const t = newTab || !this.tabs.length ? this.newTab(undefined, { partition, owner, instance }) : this.tab(tabId);
    if (t.owner === "user") this.book.select(t.id);
    this.layout();
    await t.view.webContents.loadURL(url).catch(() => undefined);
    this.emit();
    return t;
  }

  /**
   * The address bar (the computer's or the phone's): in the user's tab in front, or a new user tab when the one in
   * front is the model's (the model's tab is never navigated by the user's address bar either).
   *
   * @param text - What the user typed.
   * @param tabId - The user's tab (the phone's), else the one in front.
   */
  async userOpen(text: string, tabId?: number): Promise<void> {
    const t = this.tabs.find((x) => x.id === (tabId ?? this.active));
    await this.open(text, t?.id, !t || t.owner !== "user");
  }

  /**
   * The user's own tab of an instance (the one in front, their latest there, or a new one), brought to the front.
   *
   * @param instance - The instance (the current one when absent).
   * @returns The tab id.
   */
  userTab(instance?: string): number {
    const inst = instance && this.instances.has(instance) ? instance : instance ? DEFAULT_INSTANCE : undefined;
    const id = this.book.userTab(inst) ?? this.newTab(undefined, { instance: inst ?? this.currentInstance() }).id;
    this.select(id);
    return id;
  }

  /**
   * A blank tab in a fresh in-memory session, for the design render (its Chromium, no sign-ins, nothing kept).
   *
   * @returns The tab (the model's side, so it does not take the user's tab away).
   */
  newPrivateTab(): Tab {
    return this.newTab(undefined, { owner: "agent", partition: this.privateSession() });
  }

  /**
   * Opens a web page in a new private window: a new tab in a fresh in-memory session (see the top of this file).
   *
   * @param url - An http(s) address only (never file:, javascript:, data: or KesherAI itself).
   * @param owner - Who the tab is for (the model's private reads stay in the background).
   * @returns The tab it opened in.
   */
  async openPrivate(url: unknown, owner: TabOwner = "user"): Promise<Tab> {
    const href = privateUrl(url);
    if (!href || !paneAllows(href, this.ownPort)) throw new Error("A private tab opens web pages only (http and https).");
    return this.open(href, undefined, true, this.privateSession(), owner);
  }

  private async inPage(t: Tab, call: string): Promise<unknown> {
    this.helpers ??= pageHelpers();
    // An isolated world: the page's own scripts cannot see or change the helpers.
    const out = (await t.view.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: `(() => {\n${this.helpers}\nreturn ${call};\n})()` }], true)) as unknown;
    if (out && typeof out === "object" && "error" in out && Object.keys(out).length === 1) throw new Error(String((out as { error: unknown }).error));
    return out;
  }

  private async settle(t: Tab, ms: number): Promise<void> {
    const wc = t.view.webContents;
    await new Promise((r) => setTimeout(r, 300));
    if (!wc.isLoading()) return;
    await new Promise<void>((r) => {
      const timer = setTimeout(r, ms);
      wc.once("did-stop-loading", () => {
        clearTimeout(timer);
        r();
      });
    });
  }

  /** One command from the model (the same commands as the browser extension). */
  async run(action: string, a: Record<string, unknown>): Promise<unknown> {
    // The model's use keeps the background window (its screenshots are painted there) from closing as idle.
    this.host.use();
    // The model sees every tab, its own marked `mine` (its current one `active`); it acts only on its own.
    if (action === "tabs") return this.list().map(({ id, title, url, owner }) => ({ id, title, url, active: id === this.book.agentCurrent, mine: owner === "agent" }));
    if (action === "open") {
      const own = typeof a.tabId === "number" ? this.agentTab(a.tabId).id : undefined;
      const t = await this.open(String(a.url ?? ""), own, own === undefined, undefined, "agent");
      await this.settle(t, 20_000);
      return this.inPage(t, "readPage()");
    }
    if (action === "private-read") {
      // Stays and tours search (travel/stays.ts): one results page read in a fresh private session, then the tab is closed
      // (which clears the session). The user sees the tab while it loads. No clicks, no typing, no second page.
      const t = await this.openPrivate(a.url, "agent");
      try {
        await this.settle(t, 20_000);
        // These pages fill in their list after the load event.
        await new Promise((r) => setTimeout(r, 3000));
        return await this.inPage(t, "readPage()");
      } finally {
        this.close(t.id);
      }
    }
    if (action === "hidden-read") {
      // The Gemini research reader (packages/core/src/gemini-reader.ts): one Gemini page read in the signed-in profile, in a tab
      // that never takes the front and is closed after. No click, no typing: a chat is opened by its address. Only gemini.google.com.
      const url = String(a.url ?? "");
      if (!/^https:\/\/gemini\.google\.com\/app(\/[\w-]{1,80})?$/.test(url)) throw new Error("The research reader opens Gemini pages only.");
      // In the instance picked for the reader (its Google sign-in), as one of the model's background tabs.
      const t = this.newTab(url, { owner: "agent", instance: this.instances.usedBy("reader") });
      this.desktopSize(t);
      try {
        await this.settle(t, 20_000);
        // The chat list and the answer fill in after the load event. Only the conversation on screen is read.
        await new Promise((r) => setTimeout(r, 4000));
        return await this.readerRead(t);
      } finally {
        this.close(t.id);
      }
    }
    if (action === "social-read") return this.socialRead(String(a.url ?? ""));
    if (action.startsWith("reader-")) return this.readerTab(action, a);
    if (action === "fab-search") return this.fabSearch(String(a.path ?? ""));
    if (action === "moodle") return this.moodle(a);
    if (action === "stremio") return this.stremio(String(a.op ?? ""));
    if (action === "site-cookies") return this.siteCookies(String(a.url ?? ""));
    const t = this.agentTab(a.tabId);
    if (action === "read") return this.inPage(t, "readPage()");
    if (action === "click") {
      await this.inPage(t, `clickRef(${JSON.stringify(Number(a.ref))})`);
      await new Promise((r) => setTimeout(r, 800));
      await this.settle(t, 8000);
      return this.inPage(t, "readPage()");
    }
    if (action === "type") {
      await this.inPage(t, `typeRef(${JSON.stringify(Number(a.ref))}, ${JSON.stringify(String(a.text ?? ""))}, ${a.submit ? "true" : "false"})`);
      await new Promise((r) => setTimeout(r, a.submit ? 1200 : 300));
      if (a.submit) await this.settle(t, 8000);
      return this.inPage(t, "readPage()");
    }
    if (action === "screenshot") {
      // Pictured where it is (off screen for a background tab); the model's tab never takes the front.
      const img = await this.picture(t);
      if (img.isEmpty()) throw new Error("The page could not be pictured; open the Browser pane beside the chat and try again.");
      return { dataUrl: img.toDataURL() };
    }
    throw new Error(`Unknown action ${action}`);
  }

  /**
   * The research reader's read of a Gemini page, in parts (reader-read.ts `readInParts`): a big page (a long Deep
   * Research report) never makes one long call.
   *
   * @param t - The reader's tab.
   * @returns The page read: its controls, address and scoped text.
   */
  private async readerRead(t: Tab): Promise<Record<string, unknown>> {
    return readInParts((code) => this.inPage(t, code));
  }

  /**
   * Lays a background tab out at a desktop size (1280×900) inside the off-screen background window: a view outside any
   * window, or a narrow one, gets Gemini's phone layout with the chat list folded away.
   *
   * @param t - The tab (the research reader's).
   */
  /**
   * Social-to-map (packages/core/src/travel/social-read.ts, after the user approved the post): one social post read in the
   * user's signed-in profile, in a background tab closed after. No click, no typing. A visible password or payment-card
   * field (a login wall, a checkout) stops the read: only `{ blocked }` comes back. Otherwise only the visible caption and
   * the location tags; field values are never read.
   *
   * @param url - An https post on one of the social sites.
   */
  private async socialRead(url: string): Promise<unknown> {
    let host = "";
    try {
      const u = new URL(url);
      if (u.protocol === "https:") host = u.hostname.toLowerCase();
    } catch {
      // Not an address: refused below.
    }
    const social = ["instagram.com", "tiktok.com", "facebook.com", "threads.net", "x.com", "twitter.com", "pinterest.com", "youtube.com", "youtu.be"];
    if (!social.some((s) => host === s || host.endsWith(`.${s}`))) throw new Error("The social reader opens https posts on social sites only.");
    const t = this.newTab(url, { owner: "agent", instance: this.currentInstance() });
    this.desktopSize(t);
    try {
      await this.settle(t, 20_000);
      // Captions and location tags fill in after the load event.
      await new Promise((r) => setTimeout(r, 3000));
      return await t.view.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code: SOCIAL_READ_SCRIPT }], true);
    } finally {
      this.close(t.id);
    }
  }

  private desktopSize(t: Tab): void {
    const helper = this.host.get(this.hostSize(), "model");
    if (!helper.contentView.children.includes(t.view)) helper.contentView.addChildView(t.view);
    t.view.setBounds({ x: 0, y: 0, width: 1280, height: 900 });
    t.view.setVisible(true);
  }

  /**
   * Waits (up to 20 s) until a reader tab is on a chat's own address and a user message of it shows: Gemini fills the
   * conversation in after the load event. The reader checks the address and the text again after.
   *
   * @param t - The reader tab that loaded the chat (the same one that is read after).
   * @param url - The chat's address.
   */
  private async waitChat(t: Tab, url: string): Promise<void> {
    const path = new URL(url).pathname;
    for (let i = 0; i < 20; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      const ready = await this.inPage(t, `(() => location.pathname.replace(/\\/+$/, "") === ${JSON.stringify(path)} && [...document.querySelectorAll("user-query")].some((e) => (e.innerText || "").trim()))()`).catch(() => false);
      if (ready === true) return;
    }
  }

  /**
   * The Gemini research reader's driven tab (packages/core/src/gemini-reader.ts): hidden tabs of the signed-in
   * profile (one for the chat list, then a fresh one per chat, opened on its address and read), on gemini.google.com only.
   * It may click only the sidebar's menu button, "Show more"/"Recent", a chat entry (`/app/<id>`) and a message's "Show more" (checked here, in the page, by the element's accessible name or address), and
   * scroll; it never types or sends. A forgotten tab is closed after ten minutes.
   *
   * @param action - reader-open {url}, reader-click {tabId, ref}, reader-scroll {tabId, where: "list" | "top" | "bottom"},
   *   reader-read {tabId}, reader-go {tabId, url} (a chat's own address) or reader-close {tabId}.
   * @param a - The action's arguments.
   * @returns The page read after the action ({tabId, page} for reader-open).
   */
  private async readerTab(action: string, a: Record<string, unknown>): Promise<unknown> {
    // Only the conversation on screen (READER_SCOPED_TEXT), longer than readPage's cut; the address is the page's own.
    // Every answer names the tab and the webContents it was read from (the core logs them per chat; no content).
    const read = async (t: Tab) => ({
      ...(await this.readerRead(t)),
      tabId: t.id,
      wc: t.view.webContents.id,
    });
    if (action === "reader-open") {
      const url = String(a.url ?? "");
      if (!/^https:\/\/gemini\.google\.com\/app(\/[\w-]{1,80})?$/.test(url)) throw new Error("The research reader opens Gemini pages only.");
      const t = this.newTab(url, { owner: "agent", instance: this.instances.usedBy("reader") });
      this.desktopSize(t);
      const timer = setTimeout(() => (this.readerTabs.delete(t.id), this.close(t.id)), 10 * 60_000);
      timer.unref?.();
      this.readerTabs.set(t.id, timer);
      await this.settle(t, 20_000);
      // A chat's own address: wait until this tab shows it (its user message); the home page: the list fills in after load.
      if (/\/app\/[\w-]{6,80}$/.test(url)) await this.waitChat(t, url);
      else await new Promise((r) => setTimeout(r, 4000));
      console.info(`[gemini-reader] reader-open tab=${t.id} wc=${t.view.webContents.id} at=${new URL(t.view.webContents.getURL() || "about:blank").pathname}`);
      return { tabId: t.id, page: await read(t) };
    }
    const id = Number(a.tabId);
    const t = this.tabs.find((x) => x.id === id);
    if (!t || !this.readerTabs.has(id)) throw new Error("That is not the research reader's tab.");
    if (action === "reader-close") {
      clearTimeout(this.readerTabs.get(id));
      this.readerTabs.delete(id);
      this.close(id);
      return true;
    }
    if (!/^https:\/\/gemini\.google\.com\//.test(t.view.webContents.getURL())) throw new Error("The research reader's tab left Gemini.");
    if (action === "reader-click") {
      const ok = await this.inPage(t, `(() => {
        const el = document.querySelector('[data-kesher-ref="${Number(a.ref) | 0}"]');
        if (!el) return { error: "That element is gone; read the page again." };
        const label = (el.getAttribute("aria-label") || el.innerText || el.getAttribute("title") || "").replace(/\\s+/g, " ").trim();
        const chat = el.tagName === "A" && /^https:\\/\\/gemini\\.google\\.com\\/app\\/[\\w-]{6,80}$/.test(el.href);
        if (!chat && !${READER_CLICKS}.test(label)) return { error: "The research reader may click only the chat list and chats." };
        return clickRef(${Number(a.ref) | 0});
      })()`);
      if (ok !== true) throw new Error("The click was refused.");
      await new Promise((r) => setTimeout(r, 1500));
      await this.settle(t, 10_000);
      await new Promise((r) => setTimeout(r, 1500));
      return read(t);
    }
    if (action === "reader-scroll") {
      // "list": the last chat entry into view (its list loads older chats); "top": every scrolled box of the conversation to
      // its start (earlier turns load); "bottom": every scrolled box to its end (a standing chat's tail, the newest turns).
      // By the page's structure, never by CSS classes.
      await this.inPage(t, a.where === "top"
        ? `(() => { const m = document.querySelector("main") || document.body; for (const el of [m, ...m.querySelectorAll("*")].slice(0, 5000)) if (el.scrollHeight > el.clientHeight + 10 && el.scrollTop > 0) el.scrollTop = 0; return true; })()`
        : a.where === "bottom"
        ? `(() => { const m = document.querySelector("main") || document.body; for (const el of [m, ...m.querySelectorAll("*")].slice(0, 5000)) if (el.scrollHeight > el.clientHeight + 10) el.scrollTop = el.scrollHeight; return true; })()`
        : `(() => { const l = [...document.querySelectorAll('a[href*="/app/"]')].at(-1); if (l) l.scrollIntoView({ block: "end" }); return true; })()`);
      await new Promise((r) => setTimeout(r, 2000));
      return read(t);
    }
    if (action === "reader-read") return read(t);
    if (action === "reader-go") {
      // A chat's own address in this tab, when clicking its entry did not show it: a fresh load, so no old conversation
      // stays on the page. Gemini chats only.
      const url = String(a.url ?? "");
      if (!/^https:\/\/gemini\.google\.com\/app\/[\w-]{6,80}$/.test(url)) throw new Error("The research reader opens Gemini chats only.");
      const before = t.view.webContents.getURL();
      await t.view.webContents.loadURL(url).catch(() => undefined);
      await this.settle(t, 20_000);
      await this.waitChat(t, url);
      console.info(`[gemini-reader] reader-go tab=${t.id} wc=${t.view.webContents.id} from=${new URL(before || "about:blank").pathname} to=${new URL(t.view.webContents.getURL() || "about:blank").pathname}`);
      return read(t);
    }
    throw new Error(`Unknown action ${action}`);
  }

  /**
   * Fab's own search, run inside a fab.com tab (the user's Fab sign-in; Fab has no public API and answers only a real
   * browser). Only its search route; a fab.com tab is opened when there is none.
   */
  /**
   * The student's Moodle, read with her own sign-in in a tab on its address (RESEARCH_LOG "Students, part 19"): the
   * page's own AJAX service (`lib/ajax/service.php` with the session key from her dashboard), a course page, or one
   * file. Read only: only these GETs and the listed read methods; nothing is posted, submitted or changed.
   */
  private async moodle(a: Record<string, unknown>): Promise<unknown> {
    const base = String(a.base ?? "").replace(/\/+$/, "");
    if (!/^https:\/\/[\w.-]+(:\d+)?(\/[\w.-]+)*$/.test(base)) throw new Error("A Moodle address like https://moodle.university.ac.il");
    const op = String(a.op ?? "");
    const host = new URL(base).host;
    const inst = this.instances.usedBy("model");
    let t = this.tabs.find((x) => { if (x.partition || x.instance !== inst) return false; try { return new URL(x.view.webContents.getURL()).host === host; } catch { return false; } });
    if (!t || op === "signin") {
      // Signing in is the user's to do (a tab in front); reading is the model's (a tab in the background).
      t = await this.open(`${base}/my/`, undefined, true, undefined, op === "signin" ? "user" : "agent", inst);
      await this.settle(t, 20_000);
      if (op === "signin") return { opened: true };
    }
    const run = (code: string) => t!.view.webContents.executeJavaScriptInIsolatedWorld(1002, [{ code }], true) as Promise<unknown>;
    if (op === "call") {
      const READ = /^(core_course_get_enrolled_courses_by_timeline_classification|core_calendar_get_action_events_by_timesort|core_webservice_get_site_info)$/;
      const calls = (Array.isArray(a.calls) ? a.calls : []).slice(0, 5) as Array<{ methodname?: unknown; args?: unknown }>;
      if (!calls.length || calls.some((c) => !READ.test(String(c.methodname)))) throw new Error("Only Moodle's read methods.");
      const body = JSON.stringify(calls.map((c, index) => ({ index, methodname: String(c.methodname), args: c.args ?? {} })));
      return run(`(async () => {
        const home = await fetch(${JSON.stringify(`${base}/my/`)}, { credentials: "include" });
        const html = await home.text();
        const key = /"sesskey":"(\\w+)"/.exec(html)?.[1];
        if (!key || /login\\/index\\.php/.test(home.url)) return { signedIn: false };
        const r = await fetch(${JSON.stringify(`${base}/lib/ajax/service.php?sesskey=`)} + key, { method: "POST", credentials: "include", headers: { "content-type": "application/json" }, body: ${JSON.stringify(body)} });
        return { signedIn: true, answers: await r.json() };
      })()`);
    }
    if (op === "page") {
      const path = String(a.path ?? "");
      if (!/^\/course\/view\.php\?id=\d+$/.test(path)) throw new Error("Only a course page.");
      return run(`fetch(${JSON.stringify(base + path)}, { credentials: "include" }).then(async (r) => ({ status: r.status, url: r.url, html: (await r.text()).slice(0, 3000000) }))`);
    }
    if (op === "file") {
      const url = String(a.url ?? "");
      if (!url.startsWith(`${base}/`) || !/\/(mod\/resource\/view\.php\?id=\d+|pluginfile\.php\/)/.test(url)) throw new Error("Only a course file.");
      return run(`fetch(${JSON.stringify(url)}, { credentials: "include" }).then(async (r) => {
        const type = r.headers.get("content-type") || "";
        const name = decodeURIComponent((/filename\\*?=(?:UTF-8'')?"?([^";]+)/i.exec(r.headers.get("content-disposition") || "") || [])[1] || r.url.split("?")[0].split("/").pop() || "file");
        if (type.includes("text/html")) return { status: r.status, html: true, url: r.url };
        const buf = new Uint8Array(await r.arrayBuffer());
        if (buf.length > 60 * 1024 * 1024) return { status: 413, name };
        let bin = "";
        for (let i = 0; i < buf.length; i += 32768) bin += String.fromCharCode.apply(null, buf.subarray(i, i + 32768));
        return { status: r.status, name, type, data: btoa(bin) };
      })`);
    }
    throw new Error("Unknown Moodle step.");
  }

  /**
   * Her sign-in cookies for one video site, as a Netscape cookies file's text, so yt-dlp can fetch a lecture video she
   * can see there (Panopto, Kaltura, Vimeo…: RESEARCH_LOG "Students, part 21"). Only the cookies of that site's own
   * domain, only https, asked for on her click; the caller writes them to a temporary file and removes it after.
   */
  private async siteCookies(url: string): Promise<string> {
    let u: URL;
    try {
      u = new URL(url);
    } catch {
      throw new Error("A video link.");
    }
    if (u.protocol !== "https:") throw new Error("Only https video links.");
    // The site's registrable part (panopto.tau.ac.il → tau.ac.il keeps its sign-in cookies, which often sit on the university's domain).
    const parts = u.hostname.split(".");
    const base = parts.slice(-(parts.at(-2)!.length <= 3 && parts.length > 2 ? 3 : 2)).join(".");
    const all = await this.sessionOf(this.instances.usedBy("model")).cookies.get({});
    const mine = all.filter((c) => {
      const d = (c.domain ?? "").replace(/^\./, "");
      return d === u.hostname || u.hostname.endsWith(`.${d}`) || d.endsWith(`.${base}`) || d === base;
    });
    return ["# Netscape HTTP Cookie File", ...mine.map((c) => [c.domain?.startsWith(".") ? c.domain : (c.hostOnly ? c.domain : `.${c.domain}`), c.hostOnly ? "FALSE" : "TRUE", c.path ?? "/", c.secure ? "TRUE" : "FALSE", String(Math.floor(c.expirationDate ?? 0)), c.name, c.value].join("\t"))].join("\n");
  }

  /**
   * Stremio's own sign-in page (web.stremio.com) in a tab, so she signs in there however she likes (Google, Facebook,
   * email); then only the session key Stremio's page keeps (`localStorage.profile.auth.key`) is read back. Nothing else
   * of the page is read, and nothing is typed or clicked.
   */
  private async stremio(op: string): Promise<{ opened?: boolean; key?: string | null }> {
    const inst = this.instances.usedBy("model");
    const isStremio = (x: Tab) => {
      if (x.partition || x.instance !== inst) return false;
      try {
        return new URL(x.view.webContents.getURL()).origin === "https://web.stremio.com";
      } catch {
        return false;
      }
    };
    if (op === "signin") {
      await this.open("https://web.stremio.com/#/intro?form=login", undefined, true, undefined, "user", inst);
      return { opened: true };
    }
    const t = this.tabs.find(isStremio);
    if (!t) return { key: null };
    const code = `(() => { try { const p = JSON.parse(localStorage.getItem("profile") || "null"); const k = p && p.auth && p.auth.key; return typeof k === "string" ? k : null; } catch { return null; } })()`;
    const key = (await t.view.webContents.executeJavaScriptInIsolatedWorld(1003, [{ code }], true)) as unknown;
    return { key: typeof key === "string" && /^[\w+/=-]{10,200}$/.test(key) ? key : null };
  }

  /** The fab.com tab KesherAI opened for searching, and when it closes. */
  private fabTab?: number;
  private fabTimer?: ReturnType<typeof setTimeout>;

  private async fabSearch(path: string): Promise<{ status: number; json?: unknown }> {
    if (!/^\/i\/listings\/search\?[\w%.=&+-]*$/.test(path)) throw new Error("Only Fab's listing search.");
    const inst = this.instances.usedBy("model");
    let t = this.tabs.find((x) => !x.partition && x.instance === inst && /^https:\/\/www\.fab\.com\//.test(x.view.webContents.getURL()));
    if (!t) {
      t = await this.open("https://www.fab.com/", undefined, true, undefined, "agent", inst);
      this.fabTab = t.id;
      await this.settle(t, 20_000);
    }
    // A tab KesherAI opened for the search closes by itself two minutes after the last search (kept for the next ones).
    if (this.fabTab === t.id) {
      clearTimeout(this.fabTimer);
      this.fabTimer = setTimeout(() => {
        if (this.fabTab !== undefined && this.tabs.some((x) => x.id === this.fabTab)) this.close(this.fabTab);
        this.fabTab = undefined;
      }, 120_000);
    }
    const code = `fetch(${JSON.stringify(path)}, { credentials: "include", headers: { accept: "application/json" } }).then(async (r) => ({ status: r.status, json: r.ok && (r.headers.get("content-type") || "").includes("json") ? await r.json() : undefined }), () => ({ status: 0 }))`;
    return (await t.view.webContents.executeJavaScriptInIsolatedWorld(1001, [{ code }], true)) as { status: number; json?: unknown };
  }

  /**
   * A picture of a tab, also while it is not on screen (the pane closed on the computer, the phone looking):
   * Electron paints only a page laid out in a shown window, so a hidden tab is pictured in an off-screen window.
   */
  private async picture(t: Tab): Promise<Electron.NativeImage> {
    const wc = t.view.webContents;
    if (this.isShown(t) || (t.id === this.parkedId && this.inHost(t))) return wc.capturePage();
    return this.painted(t, () => wc.capturePage(undefined, { stayHidden: true }));
  }

  /**
   * Runs a capture (capturePage, or CDP's Page.captureScreenshot) while the tab is painted: as it is when shown, else
   * in the off-screen window below.
   */
  private async painted<T>(t: Tab, fn: () => Promise<T>): Promise<T> {
    if (this.isShown(t) || (t.id === this.parkedId && this.inHost(t))) return fn();
    // Tested in Electron 33: a page outside the window or under KesherAI's page is clipped or shows over it, and a
    // hidden window paints nothing. A window placed off the screen (shown, never focused, not in the taskbar or
    // Alt+Tab) paints, so the tab is moved there for the picture and back again.
    const { width, height } = this.hostSize();
    const helper = this.host.get({ width, height }, "model");
    if (this.win && !this.win.isDestroyed() && this.win.contentView.children.includes(t.view)) this.win.contentView.removeChildView(t.view);
    helper.contentView.addChildView(t.view);
    t.view.setBounds({ x: 0, y: 0, width, height });
    t.view.setVisible(true);
    try {
      await new Promise((r) => setTimeout(r, 400));
      return await fn();
    } finally {
      if (!helper.isDestroyed()) helper.contentView.removeChildView(t.view);
      this.layout();
    }
  }


  /** A picture of the tab in front (for the phone), as JPEG. */
  async shot(): Promise<Buffer | null> {
    const t = this.tabs.find((x) => x.id === this.active);
    if (!t) return null;
    const img = await this.picture(t);
    return img.isEmpty() ? null : img.toJPEG(70);
  }

  /** A tap from the phone at a point of the picture (0..1 across and down). */
  async tap(fx: number, fy: number): Promise<void> {
    const t = this.tabs.find((x) => x.id === this.active);
    if (!t) return;
    const [w, h] = (await t.view.webContents.executeJavaScript("[innerWidth, innerHeight]", true)) as [number, number];
    const x = Math.round(Math.min(1, Math.max(0, fx)) * w);
    const y = Math.round(Math.min(1, Math.max(0, fy)) * h);
    t.view.webContents.sendInputEvent({ type: "mouseDown", x, y, button: "left", clickCount: 1 });
    t.view.webContents.sendInputEvent({ type: "mouseUp", x, y, button: "left", clickCount: 1 });
  }

  /**
   * One picture of a tab for the phone's live view, with the app's own capture (no debugger). A tab that is not on
   * the computer's screen is kept painted off screen while the phone looks at it (`park`).
   *
   * @param id - The tab.
   * @param maxWidth - The phone's picture width in device pixels.
   * @param force - Encode even when the picture did not change (the core's keyframe/watchdog).
   * @returns The JPEG, the page's viewport in CSS pixels and whether the picture is one flat colour (`blank`);
   *   `unchanged` (no JPEG, nothing encoded) when the picture is the same as the last one; or undefined when the tab
   *   painted nothing.
   */
  async frame(id: number, maxWidth: number, force = false): Promise<{ jpg?: Buffer; unchanged?: true; width: number; height: number; blank: boolean } | undefined> {
    const t = this.tabs.find((x) => x.id === id);
    if (!t) return undefined;
    if (this.parkedId !== id) this.park(id);
    this.host.use();
    const shown = this.isShown(t);
    const size = shown ? this.bounds! : this.hostSize();
    const wc = t.view.webContents;
    let img = await wc.capturePage();
    if (img.isEmpty()) {
      // Not painted yet (just parked, or the window was hidden): ask for a paint and try once more.
      wc.invalidate();
      await new Promise((r) => setTimeout(r, 250));
      img = await wc.capturePage();
      if (img.isEmpty()) {
        // Still nothing in the background window: after a few, it is made again the other painting way.
        if (!shown && this.host.noPicture()) this.layout();
        return undefined;
      }
    }
    if (!shown) this.host.gotPicture();
    if (img.getSize().width > maxWidth) img = img.resize({ width: Math.max(200, Math.round(maxWidth)), quality: "good" });
    const px = img.getSize();
    if (force) this.frameMemo.clear();
    const seen = this.frameMemo.check(id, px.width, px.height, img.toBitmap());
    if (seen.same) return { unchanged: true, width: size.width, height: size.height, blank: seen.blank };
    return { jpg: img.toJPEG(60), width: size.width, height: size.height, blank: seen.blank };
  }

  /**
   * One input event from the phone, with the app's own input (no debugger): a tap, a scroll, a key or text.
   *
   * @param id - The tab (the user's own: the phone's session never sends input to the model's tabs).
   * @param ev - The event, in the page's CSS pixels (core remote-browser.ts `PaneInput`).
   */
  async input(id: number, ev: { kind?: unknown; x?: unknown; y?: unknown; dx?: unknown; dy?: unknown; key?: unknown; shift?: unknown; text?: unknown }): Promise<void> {
    const t = this.tab(id);
    if (t.owner !== "user") throw new Error("The phone controls the user's own tabs only.");
    const wc = t.view.webContents;
    const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0);
    if (ev.kind === "tap") {
      const at = { x: n(ev.x), y: n(ev.y) };
      wc.sendInputEvent({ type: "mouseMove", ...at });
      wc.sendInputEvent({ type: "mouseDown", ...at, button: "left", clickCount: 1 });
      wc.sendInputEvent({ type: "mouseUp", ...at, button: "left", clickCount: 1 });
    } else if (ev.kind === "wheel") {
      // Electron's wheel deltas point the other way from the phone's scroll (positive scrolls up).
      wc.sendInputEvent({ type: "mouseWheel", x: n(ev.x), y: n(ev.y), deltaX: -n(ev.dx), deltaY: -n(ev.dy), canScroll: true });
    } else if (ev.kind === "key" && typeof ev.key === "string" && INPUT_KEYS[ev.key]) {
      const keyCode = INPUT_KEYS[ev.key]!;
      const modifiers: Array<"shift"> = ev.shift === true ? ["shift"] : [];
      wc.sendInputEvent({ type: "keyDown", keyCode, modifiers });
      if (ev.key === "Enter") wc.sendInputEvent({ type: "char", keyCode: "\r", modifiers });
      wc.sendInputEvent({ type: "keyUp", keyCode, modifiers });
    } else if (ev.kind === "text" && typeof ev.text === "string" && ev.text.length <= 2000) {
      await wc.insertText(ev.text);
    }
  }

  /** The page in front (its text and selection), for "To course": the tab the user looks at. */
  async readFront(): Promise<unknown> {
    return this.inPage(this.tab(), "readPage()");
  }

  /**
   * Changes the browser instances (the pane's sheet and the phone's): add, rename, delete (its tabs close and its
   * cookies, storage and cache are wiped), pick the one the model or the reader uses, Google sign-in compatibility.
   *
   * @param a - `op` and its fields (`id`, `name`, `color`, `kind`, `on`), checked here.
   * @returns The new instance's id for `add`.
   */
  async instanceOp(a: Record<string, unknown>): Promise<{ id?: string }> {
    const id = typeof a.id === "string" ? a.id : "";
    const op = String(a.op ?? "");
    let out: { id?: string } = {};
    if (op === "add") out = { id: this.instances.add(String(a.name ?? ""), typeof a.color === "string" ? a.color : undefined, () => randomBytes(4).toString("hex")).id };
    else if (op === "rename") this.instances.rename(id, { name: typeof a.name === "string" ? a.name : undefined, color: typeof a.color === "string" ? a.color : undefined });
    else if (op === "delete") {
      if (!this.instances.has(id)) throw new Error("There is no such instance.");
      const partition = instancePartition(id);
      this.instances.remove(id);
      for (const tabId of this.book.inInstance(id)) this.close(tabId);
      const ses = session.fromPartition(partition);
      await ses.clearStorageData().then(() => ses.clearCache()).catch(() => undefined);
      this.guarded.delete(partition);
      if (this.chosen === id) this.chosen = DEFAULT_INSTANCE;
    } else if (op === "use") {
      if (!this.instances.has(id)) throw new Error("There is no such instance.");
      this.chosen = id;
      this.userTab(id);
    } else if (op === "for") this.instances.use(a.kind === "reader" ? "reader" : "model", id);
    else if (op === "google") this.instances.googleCompat = a.on !== false;
    else throw new Error("Unknown instance step.");
    this.file?.save(this.instances.toJSON());
    this.emit();
    return out;
  }

  /** Closes every tab (the app window is closing). */
  destroy(): void {
    for (const t of [...this.tabs]) this.close(t.id);
    this.host.dispose();
  }
}

/** The background window: an Electron `BaseWindow` the tabs are added to (background-host.ts `HostWindow`). */
type HostWin = BaseWindow & { resize(size: HostSize): void };

/** Far outside every screen, so the window is never seen even when shown. */
const OFF_SCREEN = -20000;

/**
 * Makes the background window: never focused, not in the taskbar or Alt+Tab, outside every screen. `offscreen`
 * shows it without focus (it paints); `hidden` never shows it (the parked tab paints with its throttling off).
 *
 * @param size - The page size.
 * @param mode - The painting way (background-host.ts).
 */
function makeHostWindow(size: HostSize, mode: HostMode): HostWin {
  const w = new BaseWindow({
    show: false,
    x: OFF_SCREEN,
    y: OFF_SCREEN,
    ...size,
    frame: false,
    skipTaskbar: true,
    focusable: false,
    ...(process.platform === "win32" ? { type: "toolbar" } : {}),
  }) as HostWin;
  w.resize = (s) => w.setBounds({ x: OFF_SCREEN, y: OFF_SCREEN, ...s });
  // The tabs outlive the window: they are taken out first, so closing it never closes a page.
  const destroy = w.destroy.bind(w);
  w.destroy = () => {
    for (const v of [...w.contentView.children]) w.contentView.removeChildView(v);
    destroy();
  };
  // Shown without activation: never takes the focus from a game or another app.
  if (mode === "offscreen") w.showInactive();
  return w;
}
