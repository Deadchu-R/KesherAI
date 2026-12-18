import { randomUUID } from "node:crypto";
import type { AgentTool, ToolContext } from "@kesher/agent";
import { chooseBrowser, type PreferredBrowser } from "./browser-choice.js";
import { BrowserLog, hostOf, PAUSED_MESSAGE, redactUrl, untrusted, UNTRUSTED_RULE } from "./browser-safety.js";
import { ControlLog } from "./control-policy.js";
import { withControlInfo } from "./control-gate.js";
import { CdpPage, type CdpTransport } from "./cdp.js";
import { cdpBrowserTools, isCdpRef, snapshotText } from "./browser-cdp-tools.js";
import { resolveSignIn, SecretFieldError, secretFieldKind } from "./browser-signin.js";
import { isCardLabel, secretFieldRefusal } from "./secret-fields.js";
import { ExtensionCdp, extensionHasCdp } from "./browser-ext-cdp.js";
import { browserFindTool, matchSnapshot } from "./vision-find-tools.js";
import type { Grounding } from "./vision-service.js";

/** The part of a WebSocket the bridge uses. */
export interface BridgeSocket {
  send(data: string): void;
  close(): void;
  on(event: "message", fn: (data: Buffer | string) => void): void;
  on(event: "close", fn: () => void): void;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
}

/** A tab as the extension reports it. */
export interface BrowserTab {
  id: number;
  title: string;
  url: string;
  active: boolean;
}

/**
 * The link to the KesherAI browser extension: the extension connects to this
 * computer's server over a WebSocket, and the agent's browser tools send it
 * commands (list tabs, open, read, click, type, screenshot). It acts in the
 * user's own browser, where they are already signed in.
 */
/** KesherAI's own browser pane (the desktop app): carries out the same commands as the extension. */
export type PaneHandler = (action: string, args: Record<string, unknown>) => Promise<unknown>;

/** Rejects when a promise takes longer than `ms` (a picture for watching must never hang a request). */
function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: NodeJS.Timeout | undefined;
  return Promise.race([p, new Promise<never>((_, reject) => (t = setTimeout(() => reject(new Error("timed out")), ms)))]).finally(() => clearTimeout(t));
}

/** The model's answer when it asks for the tab the owner drives from their phone (remote-browser.ts). */
/**
 * The time limit of one pane command. The Gemini research reader's commands wait for a chat to load and then read it in
 * parts (browser-pane.ts), which takes longer on a big page (a Deep Research report): 3 minutes; any other command 60 s.
 *
 * @param action - The command.
 */
export function paneLimit(action: string): number {
  return action === "hidden-read" || action.startsWith("reader-") ? 180_000 : 60_000;
}

/** The pane's answers when the model has no tab open (browser-pane.ts `tab`, `agentTarget`). */
const NO_TAB = /no tab (is )?open in KesherAI's browser/i;

export const USER_DRIVING_MESSAGE = "That tab is the user's: they are using it from their phone right now. Work in your own tab instead (browser_open opens a page in it); the user's tab stays theirs.";

/** Sends the agent's browser commands to KesherAI's own pane or to the user's browser (the extension). */
export class BrowserBridge {
  private socket: BridgeSocket | undefined;
  private pane: PaneHandler | undefined;
  private pending = new Map<string, Pending>();
  private info: { browser?: string; version?: string; since?: number } = {};
  /** The extension's CDP (Chrome, extension 0.3.0+), and the user's Chrome tabs KesherAI drives over it. */
  private extCdp: ExtensionCdp | undefined;
  private chromeTabs = new Map<number, CdpPage>();
  /** Calls running now, so Stop can end them all (the chat's and every helper's). */
  private running = new Set<AbortController>();
  private stoppedAt = 0;
  /** What the browser tools did (the pane's activity strip, the phone). */
  readonly log = new BrowserLog();
  /** Safety v2's decisions for browser and computer actions of every chat (control-policy.ts): the action log. */
  readonly decisions = new ControlLog();
  /** The last page read per browser and tab ("pane:front", "chrome:7"): ref → what the element is, for approval cards. */
  readonly labels = new Map<string, Map<string, string>>();

  /**
   * Stop (the pane's button, Ctrl+Alt+Esc): ends every browser command now and refuses new ones for 10 seconds, so
   * the chat and its helpers see "the user pressed Stop" and tell the user instead of going on.
   */
  stop(): void {
    this.stoppedAt = Date.now();
    this.takenAt = 0;
    for (const g of [...this.givers]) g();
    for (const c of this.running) c.abort();
    this.running.clear();
    // The user's Chrome: let go of every tab, so Chrome's "debugging" bar goes away too.
    if (this.socket && this.chromeTabs.size) {
      this.socket.send(JSON.stringify({ id: randomUUID(), action: "cdp-detach-all", args: {} }));
      for (const p of this.chromeTabs.values()) p.dispose();
      this.chromeTabs.clear();
    }
    this.log.add({ tool: "stop", ok: true, note: "Stopped by the user" });
  }

  /** Since when the user paused browser and computer control (0: not paused). */
  private pausedAt = 0;

  /**
   * Pause (the phone's live view, the banner): refuses every new browser and computer action until the user resumes,
   * without ending the chats. Unlike Stop it lasts until it is turned off; it is not kept across a restart.
   *
   * @param on - Pause, or resume.
   */
  setPaused(on: boolean): void {
    if (on === this.paused()) return;
    this.pausedAt = on ? Date.now() : 0;
    this.log.add({ tool: on ? "pause" : "resume", ok: true, note: on ? "Paused by the user" : "Resumed by the user" });
  }

  /** Since when the user has taken over KesherAI's browser pane (0: not), and who waits for them to give it back. */
  private takenAt = 0;
  private givers = new Set<() => void>();
  /** The user's setting: which browser the tools use when the model does not say (Settings → Browser and computer). */
  preferred: () => PreferredBrowser = () => "auto";

  /**
   * Take over (the pane's button): the model's next browser command waits while the user clicks and types
   * themselves, until {@link giveBack}. The chat is not ended; it just waits.
   *
   * @param on - Take over, or give back.
   */
  setTakeOver(on: boolean): void {
    if (on === this.takenOver()) return;
    this.takenAt = on ? Date.now() : 0;
    this.log.add({ tool: on ? "takeover" : "giveback", ok: true, note: on ? "The user took over" : "The user gave back" });
    if (!on) for (const g of [...this.givers]) g();
  }

  /** @returns Whether the user has taken over the pane now. */
  takenOver(): boolean {
    return this.takenAt > 0;
  }

  /**
   * Waits while the user has the pane (resolves at once when they do not).
   *
   * @param signal - Abort to stop waiting (the chat's Stop).
   * @returns `true` when it had to wait, so the caller gives the model a fresh look instead of running a stale command.
   */
  async waitForGiveBack(signal?: AbortSignal): Promise<boolean> {
    if (!this.takenOver()) return false;
    await new Promise<void>((resolve, reject) => {
      const done = () => { this.givers.delete(done); signal?.removeEventListener("abort", stop); resolve(); };
      const stop = () => { this.givers.delete(done); reject(new Error("Stopped.")); };
      this.givers.add(done);
      signal?.addEventListener("abort", stop, { once: true });
    });
    return true;
  }

  /** @returns Whether browser and computer control are paused. */
  paused(): boolean {
    return this.pausedAt > 0;
  }

  /** @returns Whether the browser tools acted in the last 15 seconds, and the last actions. */
  activity(n = 30): { active: boolean; stoppedAt: number; takenOver: boolean; log: ReturnType<BrowserLog["last"]> } {
    // Calls ended by a Stop are logged just after it; they are not activity.
    const last = this.log.lastAt();
    return { active: Date.now() - last < 15_000 && last - this.stoppedAt > 2000, stoppedAt: this.stoppedAt, takenOver: this.takenOver(), log: this.log.last(n) };
  }

  /** @throws Error while a Stop is fresh (10 seconds). */
  private gate(): void {
    if (Date.now() - this.stoppedAt < 10_000) throw new Error("The user pressed Stop. Do not continue using the browser; tell the user what you were doing and wait for them.");
    if (this.paused()) throw new Error(PAUSED_MESSAGE);
  }

  /**
   * Runs one command with a time limit, ending it on the caller's abort or on Stop.
   *
   * @param action - For the timeout message.
   * @param start - Starts the command.
   * @param signal - The caller's abort.
   * @param onEnd - Cleanup when it ends early (the extension's pending entry).
   * @param ms - The time limit (default 60 s; longer while Chrome asks the user for a permission).
   */
  private guarded<T>(action: string, start: () => Promise<T>, signal?: AbortSignal, onEnd?: () => void, ms = 60_000): Promise<T> {
    try {
      this.gate();
    } catch (e) {
      return Promise.reject(e as Error);
    }
    const ctl = new AbortController();
    this.running.add(ctl);
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const end = (fn: () => void) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        this.running.delete(ctl);
        fn();
      };
      const timer = setTimeout(() => end(() => { onEnd?.(); reject(new Error(`The browser did not answer "${action}" in time.`)); }), ms);
      signal?.addEventListener("abort", () => end(() => { onEnd?.(); reject(new Error("Stopped.")); }), { once: true });
      ctl.signal.addEventListener("abort", () => end(() => { onEnd?.(); reject(new Error("The user pressed Stop in the browser. Do not continue using the browser; tell the user what you were doing.")); }), { once: true });
      start().then((v) => end(() => resolve(v)), (e: Error) => end(() => reject(e)));
    });
  }

  /** The pane's tabs that KesherAI can drive over CDP (Phase 1), by tab id. */
  private cdpTabs = new Map<number, CdpPage>();

  /**
   * A tab of the pane got its debugger (it opened, or its developer tools closed): its console and network are kept
   * from now on, and the CDP tools can act on it.
   *
   * @param tabId - The pane's tab id.
   * @param transport - The tab's CDP connection.
   * @param painted - Runs a capture while the tab is painted (a hidden tab is moved where it paints).
   */
  attachCdpTab(tabId: number, transport: CdpTransport, painted?: <T>(fn: () => Promise<T>) => Promise<T>): void {
    this.cdpTabs.get(tabId)?.dispose();
    const page = new CdpPage(transport, painted);
    this.cdpTabs.set(tabId, page);
    this.cdpRaw.set(tabId, { transport, painted: painted ?? ((fn) => fn()) });
    void page.enable();
  }

  /** A tab closed, or its debugger was taken (the user opened its developer tools). */
  detachCdpTab(tabId: number): void {
    this.cdpTabs.get(tabId)?.dispose();
    this.cdpTabs.delete(tabId);
    this.cdpRaw.delete(tabId);
  }

  /** Each pane tab's own CDP connection and capture helper, for the phone's live view (remote-browser.ts). */
  private cdpRaw = new Map<number, { transport: CdpTransport; painted: <T>(fn: () => Promise<T>) => Promise<T> }>();

  /**
   * A pane tab's CDP connection, for the user's own live view from the phone (never for the model's tools).
   *
   * @param tabId - The pane's tab id.
   * @returns The connection and its capture helper, or undefined while the tab has no debugger.
   */
  paneCdp(tabId: number): { transport: CdpTransport; painted: <T>(fn: () => Promise<T>) => Promise<T> } | undefined {
    return this.cdpRaw.get(tabId);
  }

  /** Who drives the pane from their phone now ("Open the PC's browser"), or undefined. */
  private drivingNow: { device: string; tabId: number; since: number } | undefined;
  /** Called when that changes (the desktop app shows its note on the pane). */
  onDriving: () => void = () => undefined;

  /**
   * The owner's phone started or ended driving the pane. The model goes on in its own (agent) tabs meanwhile; only the
   * tab the phone drives is refused to it ({@link USER_DRIVING_MESSAGE}), so the two never act on the same page.
   *
   * @param d - The phone's name and the tab, or undefined when it ends.
   */
  setDriving(d: { device: string; tabId: number } | undefined): void {
    this.drivingNow = d ? { ...d, since: Date.now() } : undefined;
    this.onDriving();
  }

  /** @returns Who drives the pane from their phone now, or undefined. */
  driving(): { device: string; tabId: number; since: number } | undefined {
    return this.drivingNow;
  }

  /** The pane's tab a call means: its `tabId`, or the model's current tab (the pane marks it `active` for the model). */
  async paneTabId(input: Record<string, unknown>, signal?: AbortSignal, open = false): Promise<number> {
    if (typeof input.tabId === "number") return input.tabId;
    const front = async () => (await this.call<BrowserTab[]>("tabs", {}, signal)).find((x) => x.active);
    let t = await front();
    if (!t && open) {
      // A page action (run code, click, type) with no tab open: open one for the model, then try once more.
      await this.openForAgent(signal);
      t = await front();
      // The new tab's debugger attaches as it opens; give it a moment.
      for (let i = 0; t && !this.cdpTabs.has(t.id) && i < 15; i++) await new Promise((r) => setTimeout(r, 200));
    }
    if (!t) throw new Error("No tab is open in KesherAI's browser: open one with browser_open.");
    return t.id;
  }

  /** The last address the model asked to open in the pane, and when (an automatic tab opens it again for 10 minutes). */
  private lastAsked: { url: string; at: number } | undefined;

  /** Whether a pane command's address is a real web page the pane can open (http/https off KesherAI's own port, not about:blank). */
  private paneOpens(url: unknown): boolean {
    return typeof url === "string" && /^https?:\/\/(?!localhost\b|.*\.localhost\b)/i.test(url);
  }

  /**
   * Opens a tab of the model's own in the pane, because a page action came with none open: the address it last asked
   * for (in the last 10 minutes), else a blank page. Logged, so the action log shows why a tab appeared.
   */
  private async openForAgent(signal?: AbortSignal): Promise<void> {
    const pane = this.pane;
    if (!pane) throw new Error("This tool needs KesherAI's own browser, which runs in the desktop app.");
    const url = this.lastAsked && Date.now() - this.lastAsked.at < 10 * 60_000 ? this.lastAsked.url : "about:blank";
    // The pane reads the new page after opening it; a blank page may have nothing to read, but the tab is open, so the
    // retry goes on (it fails with the first error if no tab came). A Stop or Pause still ends it.
    await this.guarded("open", () => pane("open", { url }), signal, undefined, paneLimit("open")).catch((e: Error) => {
      if (signal?.aborted || /Stop|pause/i.test(e.message)) throw e;
    });
    this.log.add({ tool: "browser_open", ...(url === "about:blank" ? {} : { site: hostOf(url) }), target: url, ok: true, note: "Opened by KesherAI: the agent acted with no tab open" });
  }

  /**
   * Runs CDP steps on a tab of the pane, with the same time limit, abort and Stop as every browser command.
   *
   * @param input - The tool's input (`tabId`, `browser`).
   * @param fn - The steps.
   * @param signal - The caller's abort.
   * @throws Error for the user's own Chrome (the extension's CDP is Phase 2) or a tab without a debugger.
   */
  async withCdp<T>(input: Record<string, unknown>, fn: (page: CdpPage, tabId: number) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.cdpTarget(input) === "chrome") {
      const ext = this.extCdp;
      if (!ext)
        throw new Error(
          /firefox/i.test(this.info.browser ?? "")
            ? "Firefox has no debugger for extensions: use browser_read, browser_click and browser_type (number refs) there."
            : "The KesherAI extension in the user's browser is older than 0.3.0: ask the user to update it (Settings → Browser). Until then use browser_read, browser_click and browser_type there.",
        );
      const tabId = await this.cdpTabId(input, signal);
      let page = this.chromeTabs.get(tabId);
      if (!page) {
        // The first CDP step on this tab: the extension may ask the user for the debugger and the site (up to 2 min).
        await this.guarded("attach", () => this.sendExt("cdp-attach", { tabId }), signal, undefined, 150_000);
        const front = <R>(f: () => Promise<R>) => this.sendExt("front", { tabId }).then(f);
        page = new CdpPage(ext.transport(tabId), front);
        this.chromeTabs.set(tabId, page);
        await page.enable();
      }
      const p = page;
      this.lastChromeTab = tabId;
      return this.guarded("cdp", () => fn(p, tabId), signal);
    }
    if (!this.pane) throw new Error("This tool needs KesherAI's own browser, which runs in the desktop app.");
    const tabId = await this.paneTabId(input, signal, true);
    if (tabId === this.drivingNow?.tabId) throw new Error(USER_DRIVING_MESSAGE);
    const page = this.cdpTabs.get(tabId);
    if (!page) throw new Error("KesherAI cannot inspect this tab now (are its developer tools open? close them and try again).");
    return this.guarded("cdp", () => fn(page, tabId), signal);
  }

  /** The user's Chrome tab KesherAI drove last (the phone's live view shows its picture). */
  private lastChromeTab: number | undefined;
  private chromePeekCache: { at: number; tabId: number; shot: { jpg: Buffer; url: string; title: string } } | undefined;

  /** @returns The site of the user's Chrome tab KesherAI drives now (attached), or undefined when none. */
  chromeDriving(): string | undefined {
    const c = this.chromePeekCache;
    if (this.lastChromeTab === undefined || !this.chromeTabs.has(this.lastChromeTab)) return undefined;
    return c && c.tabId === this.lastChromeTab ? hostOf(c.shot.url) || "chrome" : "chrome";
  }

  /**
   * A small picture of the user's Chrome tab that KesherAI drives now (the phone's live view), with its address and
   * title. Only a tab it is attached to (so only an allowed site, while Chrome shows its "debugging" bar); it never
   * brings the tab to the front, and pictures are reused for a second so several screens watching cost one.
   *
   * @param maxWidth - Width at most (320–1280).
   * @returns The picture, or undefined when no Chrome tab is driven (or the tab cannot be pictured now).
   */
  async chromePeek(maxWidth = 960): Promise<{ jpg: Buffer; url: string; title: string } | undefined> {
    const tabId = this.lastChromeTab;
    const page = tabId === undefined ? undefined : this.chromeTabs.get(tabId);
    if (!page || tabId === undefined) return undefined;
    const c = this.chromePeekCache;
    if (c && c.tabId === tabId && Date.now() - c.at < 1000) return c.shot;
    try {
      const [jpg, where] = await withTimeout(Promise.all([page.peek(Math.min(1280, Math.max(320, maxWidth))), page.where()]), 4000);
      const shot = { jpg, url: redactUrl(where.url), title: where.title.slice(0, 200) };
      this.chromePeekCache = { at: Date.now(), tabId, shot };
      return shot;
    } catch {
      return undefined;
    }
  }

  /** Which browser a call goes to: KesherAI's pane unless the user's own was asked for (or there is no pane). */
  cdpTarget(input: Record<string, unknown>): "pane" | "chrome" {
    return this.pane && (input.browser !== "chrome" || !this.socket) ? "pane" : "chrome";
  }

  /** Whether CDP tools can act on the browser a call goes to (the pane, or Chrome with extension 0.3.0+). */
  canCdp(input: Record<string, unknown>): boolean {
    return this.cdpTarget(input) === "pane" ? !!this.pane : !!this.extCdp;
  }

  /** The tab a CDP call means, in its browser: its `tabId`, or the one in front. */
  async cdpTabId(input: Record<string, unknown>, signal?: AbortSignal): Promise<number> {
    if (this.cdpTarget(input) === "pane") return this.paneTabId(input, signal);
    if (typeof input.tabId === "number") return input.tabId;
    const tabs = await this.call<BrowserTab[]>("tabs", { browser: "chrome" }, signal);
    const t = tabs.find((x) => x.active);
    if (!t) throw new Error("No tab is open in the user's browser.");
    return t.id;
  }

  /** Brings a tab to the front, in the pane or in the user's Chrome. */
  async frontTab(input: Record<string, unknown>, signal?: AbortSignal): Promise<number> {
    const id = await this.cdpTabId(input, signal);
    if (this.cdpTarget(input) === "pane") await this.paneCall("pane-select", { id });
    else await this.guarded("front", () => this.sendExt("front", { tabId: id }), signal);
    return id;
  }

  /** Closes a tab, in the pane or in the user's Chrome. */
  async closeTab(input: Record<string, unknown>, signal?: AbortSignal): Promise<number> {
    const id = await this.cdpTabId(input, signal);
    if (this.cdpTarget(input) === "pane") await this.paneCall("pane-close", { id });
    else await this.guarded("close", () => this.sendExt("close", { tabId: id }), signal);
    return id;
  }

  /**
   * What a CDP ref is (`button "Send"`), from the tab's last snapshot, for approval cards.
   *
   * @param browser - Which browser's tab (default KesherAI's pane).
   */
  cdpLabel(tabId: number, ref: string, browser: "pane" | "chrome" = "pane"): string | undefined {
    return (browser === "chrome" ? this.chromeTabs : this.cdpTabs).get(tabId)?.labels.get(ref);
  }

  /**
   * The pane's tab in front, for the user's own Debug drawer (not the model): no Stop gate and no action log, so
   * looking at the console still works right after a Stop. Same time limit.
   *
   * @param fn - What to do with the tab.
   * @throws Error without a pane, a tab, or the tab's debugger.
   */
  async userCdp<T>(fn: (page: CdpPage, tabId: number) => Promise<T>): Promise<T> {
    if (!this.pane) throw new Error("KesherAI's browser is part of the desktop app: open KesherAI on the computer.");
    const tabId = await this.paneTabId({});
    const page = this.cdpTabs.get(tabId);
    if (!page) throw new Error("KesherAI cannot inspect this tab now (are its developer tools open? close them and try again).");
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("The browser did not answer in time.")), 60_000)));
    try {
      return await Promise.race([fn(page, tabId), late]);
    } finally {
      clearTimeout(timer);
    }
  }

  /** @returns Whether an extension is connected, and which browser. */
  status(): { connected: boolean; browser?: string; version?: string; since?: number; pane: boolean; extension: boolean; extensionCdp: boolean } {
    return { connected: !!this.socket || !!this.pane, ...this.info, pane: !!this.pane, extension: !!this.socket, extensionCdp: !!this.extCdp };
  }

  /**
   * The desktop app's own browser pane (replacing an older one); `undefined` removes it.
   *
   * @param handler - Carries out one command in the pane.
   */
  attachPane(handler: PaneHandler | undefined): void {
    this.pane = handler;
  }

  /** Whether the desktop app's browser pane is connected (the design render uses its Chromium). */
  hasPane(): boolean {
    return !!this.pane;
  }

  /**
   * A command for the pane itself (its tabs, a picture of it, a tap), for the phone's view of it.
   *
   * @param action - pane-state, pane-shot, pane-tap, pane-go, pane-nav, pane-select, pane-close, pane-new.
   * @param args - The command's arguments.
   * @returns The pane's answer.
   */
  paneCall<T>(action: string, args: Record<string, unknown> = {}): Promise<T> {
    if (!this.pane) return Promise.reject(new Error("KesherAI's browser is part of the desktop app: open KesherAI on the computer."));
    return this.pane(action, args) as Promise<T>;
  }

  /**
   * Takes a new connection from the extension (replacing an older one).
   *
   * @param socket - The WebSocket.
   * @param hello - What the extension said about itself (`features: "cdp"` from 0.3.0 in Chrome-family browsers).
   */
  attach(socket: BridgeSocket, hello: { browser?: string; version?: string; features?: string }): void {
    this.socket?.close();
    this.socket = socket;
    const { features: _f, ...info } = hello;
    this.info = { ...info, since: Date.now() };
    const ext = extensionHasCdp(hello) ? new ExtensionCdp((action, args) => this.sendExt(action, args)) : undefined;
    this.extCdp = ext;
    socket.on("message", (raw) => {
      let msg: { id?: string; ok?: boolean; result?: unknown; error?: string; type?: string; tabId?: unknown; method?: unknown; params?: unknown; reason?: unknown };
      try {
        msg = JSON.parse(String(raw)) as typeof msg;
      } catch {
        return;
      }
      if (msg.type === "ping") return socket.send(JSON.stringify({ type: "pong" }));
      if (msg.type === "cdp-event") return ext?.event(msg);
      if (msg.type === "cdp-detached" && typeof msg.tabId === "number") {
        this.chromeTabs.get(msg.tabId)?.dispose();
        this.chromeTabs.delete(msg.tabId);
        // "Cancel" on Chrome's "started debugging this browser" bar is the user's Stop.
        if (msg.reason === "canceled_by_user") this.stop();
        return;
      }
      const p = msg.id ? this.pending.get(msg.id) : undefined;
      if (!p) return;
      this.pending.delete(msg.id!);
      if (msg.ok) p.resolve(msg.result);
      else p.reject(new Error(msg.error ?? "The browser could not do that."));
    });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.socket = undefined;
      this.info = {};
      this.extCdp = undefined;
      for (const p of this.chromeTabs.values()) p.dispose();
      this.chromeTabs.clear();
      for (const [id, p] of this.pending) {
        p.reject(new Error("The browser extension disconnected."));
        this.pending.delete(id);
      }
    });
  }

  /**
   * Sends one command to the extension.
   *
   * @param action - tabs, open, read, click, type, scroll, screenshot.
   * @param args - The command's arguments.
   * @param signal - Abort to stop waiting.
   * @returns The extension's answer.
   */
  call<T>(action: string, args: Record<string, unknown> = {}, signal?: AbortSignal): Promise<T> {
    // KesherAI's own pane first (the user watches it there); the user's browser when asked for, or without a pane.
    const pane = this.pane;
    if (pane && (args.browser !== "chrome" || !this.socket)) {
      // The tab the owner drives from the phone is theirs (the pane itself also keeps the model to its own tabs).
      if (typeof args.tabId === "number" && args.tabId === this.drivingNow?.tabId) return Promise.reject(new Error(USER_DRIVING_MESSAGE));
      const { browser: _b, ...rest } = args;
      const run = () => this.guarded(action, () => pane(action, rest) as Promise<T>, signal, undefined, paneLimit(action));
      if (action === "open") {
        if (this.paneOpens(rest.url)) this.lastAsked = { url: String(rest.url), at: Date.now() };
        return run();
      }
      // A page action with no tab of the model's open: open one (blank, or the address it last asked for) and try once more.
      if (typeof rest.tabId === "number") return run();
      return run().catch(async (e: Error) => {
        if (!NO_TAB.test(e.message)) throw e;
        await this.openForAgent(signal);
        return run();
      });
    }
    if (!this.socket) return Promise.reject(new Error("The KesherAI browser extension is not connected. Install it from Settings → Browser, and keep the browser open."));
    let id = "";
    return this.guarded<T>(
      action,
      () => {
        const sent = this.sendExt<T>(action, args);
        id = this.lastId;
        return sent;
      },
      signal,
      () => this.pending.delete(id),
    );
  }

  /** The id of the last command sent to the extension (so a guarded call can drop its pending entry). */
  private lastId = "";

  /**
   * Sends one command to the extension and waits for its answer, with no time limit or Stop of its own (callers wrap
   * it in `guarded`; CDP steps run inside a guarded tool call already). An answer that never comes is dropped after
   * three minutes, so nothing waits for ever.
   */
  private sendExt<T>(action: string, args: Record<string, unknown>): Promise<T> {
    const socket = this.socket;
    if (!socket) return Promise.reject(new Error("The KesherAI browser extension disconnected."));
    const id = randomUUID();
    this.lastId = id;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error(`The browser did not answer "${action}" in time.`));
      }, 180_000);
      timer.unref?.();
      const done = (fn: () => void) => {
        clearTimeout(timer);
        fn();
      };
      this.pending.set(id, { resolve: (v) => done(() => resolve(v as T)), reject: (e) => done(() => reject(e)) });
      socket.send(JSON.stringify({ id, action, args }));
    });
  }
}

/** A page as the pane or the extension reads it. */
/** Browser tools whose result is the page: a sign-in, code or robot check there shows the sign-in card. */
const PAGE_TOOLS = new Set(["browser_read", "browser_open", "browser_click", "browser_type", "browser_snapshot", "browser_hover", "browser_select", "browser_press_key", "browser_click_at", "browser_wait", "browser_navigate"]);

interface PageRead {
  url: string;
  title: string;
  text: string;
  elements: string[];
}

export { hostOf };

/** Tools asked about every time, in every mode and whatever "Always" says (plan, Phase 0): their reason on the card. */
const ALWAYS_ASK: Record<string, string> = {
  browser_eval: "Runs code inside the web page: it can read and change anything on the page, so it is asked every time.",
  browser_upload: "Sends a file from this computer to the web site, so it is asked every time.",
  browser_download: "Downloads a file to this computer, so it is asked every time.",
};

/**
 * The agent's browser tools, when the extension is connected. Looking at
 * pages asks first in "ask" mode (they may hold private things); acting on
 * them (open, click, type) asks unless the mode is "auto". The extension
 * never types into password fields. Page text reaches the model marked as
 * untrusted data; every action goes to the bridge's log; approval cards name
 * the element ("button \"Send\"") and the site, not a bare ref.
 *
 * @param b - The bridge.
 * @param saveShot - Keeps a screenshot as an asset (its id), so the chat shows it as a small picture in the step.
 * @param opts.ffmpeg - FFmpeg's program when it is on the computer (WebM recordings); never downloads it.
 * @returns The tools, or none when no browser is connected.
 */
export function browserTools(b: BrowserBridge, saveShot?: (data: Buffer, mimeType: string) => Promise<string>, opts: { ffmpeg?: () => Promise<string | undefined>; vision?: () => Grounding | undefined } = {}): AgentTool[] {
  if (!b.status().connected) return [];
  const both = b.status().pane && b.status().extension;
  /** Whether snapshot refs and CDP options exist (KesherAI's pane, or Chrome with extension 0.3.0+). */
  const cdpAny = b.status().pane || b.status().extensionCdp;
  const tabArg = {
    tabId: { type: "number", description: "The tab's id from browser_tabs. Leave out for the tab in front." },
    ...(both ? { browser: { type: "string", enum: ["pane", "chrome"], description: "pane: KesherAI's own browser, which the user watches. chrome: the user's own browser, for sites where they are signed in. Leave out to use the user's setting." } } : {}),
  };
  /** Which browser a call goes to: the pane unless the user's own was asked for (and is there). */
  const target = (input: Record<string, unknown>) => b.cdpTarget(input);
  const labelKey = (input: Record<string, unknown>, tab?: unknown) => `${target(input)}:${typeof tab === "number" ? tab : "front"}`;
  /** Keeps what each ref is (for approval cards), then gives the page to the model as untrusted data. */
  const pageText = (r: PageRead, input: Record<string, unknown>) => {
    const refs = new Map<string, string>();
    for (const e of r.elements ?? []) {
      const m = /^\[?(?:ref=)?(\w+)\]?:\s*(.+)$/.exec(e);
      if (m) refs.set(m[1]!, m[2]!.slice(0, 120));
    }
    b.labels.set(labelKey(input, input.tabId), refs);
    if (input.tabId === undefined) b.labels.set(labelKey(input, "front"), refs);
    const body = `${r.title}\n${r.url}\n\n${r.text}\n\nElements you can use (ref: what it is):\n${r.elements?.join("\n") || "(none)"}`;
    return untrusted(hostOf(r.url) ?? r.url, body);
  };
  /**
   * Calls the safety gate let through without a card because they type into a password or code field (the tool
   * refuses those). The refusal is bound to the call itself: a page that renames the field between the gate and the
   * step, or a tool other than browser_type given a ref and text, still types nothing (security scan 2026-11-27 night).
   */
  const secretCalls = new WeakMap<object, SecretFieldError["wall"]>();
  /** Whether a call goes over CDP: a snapshot ref ("e12") in KesherAI's own pane or in Chrome (extension 0.3.0+). */
  const viaCdp = (input: Record<string, unknown>) => isCdpRef(input.ref) && b.canCdp(input);
  /** What a ref is, from the last read or snapshot of that tab: `button "Send"`, or "element 7" when unknown. */
  const labelOf = async (input: Record<string, unknown>, signal?: AbortSignal) => {
    const ref = String(input.ref ?? "").trim();
    let label: string | undefined;
    if (viaCdp(input)) {
      const id = await b.cdpTabId(input, signal).catch(() => undefined);
      label = id === undefined ? undefined : b.cdpLabel(id, ref, target(input));
    } else label = (b.labels.get(labelKey(input, input.tabId)) ?? b.labels.get(labelKey(input)))?.get(ref);
    return label ? `${label} (ref ${ref})` : `element ${ref}`;
  };
  // "Always allow" for the browser is per web site (like Claude in Chrome): the site of the address, or of the tab.
  const siteOf = (url: string): string | undefined => {
    const host = hostOf(url);
    // The host with its port: "Always" on localhost:5173 (a dev server) is not every local service.
    return host ? `site:${host}` : undefined;
  };
  const tabSite = async (input: Record<string, unknown>, signal?: AbortSignal): Promise<string | undefined> => {
    const tabs = await b.call<BrowserTab[]>("tabs", { browser: input.browser }, signal);
    const t = typeof input.tabId === "number" ? tabs.find((x) => x.id === input.tabId) : tabs.find((x) => x.active);
    return t ? siteOf(t.url) : undefined;
  };
  /** " on mail.example.com" for a card, or nothing when the tab is unknown. */
  const onSite = async (input: Record<string, unknown>, signal?: AbortSignal) => {
    const site = await tabSite(input, signal).catch(() => undefined);
    return site ? ` on ${site.slice(5)}` : "";
  };
  /**
   * Fills in which browser a call goes to when the model did not say (the user's setting, what is connected, what
   * they named). Used before the approval card is built (its preview and site) and again when the tool runs, so the
   * card names the browser that is really used.
   *
   * @param input - The call's arguments.
   * @param ctx - The tool context (the user's latest message).
   * @returns The arguments with `browser` set, or `ask` when the user named a browser that is not available.
   */
  const withBrowser = (input: Record<string, unknown>, ctx: ToolContext): { input: Record<string, unknown> } | { ask: string } => {
    if (!both || input.browser !== undefined) return { input };
    const c = chooseBrowser({ preferred: b.preferred(), pane: b.status().pane, chrome: b.status().extension, lastUser: ctx.lastUser });
    return "ask" in c ? { ask: c.ask } : { input: { ...input, browser: c.browser } };
  };
  const scoped = (t: AgentTool): AgentTool => ({
    ...t,
    scopeOf: async (input, ctx) => {
      const r = withBrowser(input, ctx);
      const i = "input" in r ? r.input : input;
      return t.spec.name === "browser_open" ? siteOf(String(i.url ?? "")) : tabSite(i, ctx.signal);
    },
  });
  /** Logs each call (tool, site, what it acted on, result) and adds the always-ask rule. */
  const logged = (t: AgentTool): AgentTool => ({
    ...t,
    ...(ALWAYS_ASK[t.spec.name] ? { askFirst: () => ALWAYS_ASK[t.spec.name] } : {}),
    // The card's text is made with the browser the call will really use (not the default).
    ...(t.preview ? { preview: async (input: Record<string, unknown>, ctx: ToolContext) => { const r = withBrowser(input, ctx); return t.preview!("input" in r ? r.input : input, ctx); } } : {}),
    run: async (input0, ctx) => {
      // The user has the pane: wait, then give the model a fresh look instead of a command that may be stale.
      if (await b.waitForGiveBack(ctx.signal)) return gaveBack(ctx);
      // Which browser, when the model did not say: the user's setting, what is connected, what they named.
      const resolved = withBrowser(input0, ctx);
      if ("ask" in resolved) throw new Error(resolved.ask);
      const input = resolved.input;
      // The gate marked the original arguments (a password field): the copy with the browser filled in carries it on.
      const wall0 = input === input0 ? undefined : secretCalls.get(input0);
      if (wall0) secretCalls.set(input, wall0);
      const what = input.url ? String(input.url) : input.ref !== undefined ? await labelOf(input, ctx.signal) : undefined;
      // Who made the call, so the action log names the chat or helper.
      const who = { ...(ctx.chatId ? { chat: ctx.chatId } : {}), ...(ctx.helper ? { helper: ctx.helper } : {}) };
      try {
        const out = await t.run(input, ctx);
        const url = /\n(https?:\/\/\S+)\n/.exec(out.output)?.[1];
        b.log.add({ tool: t.spec.name, ...(url ? { site: hostOf(url) } : {}), ...(what ? { target: what } : {}), ok: true, ...who });
        return out;
      } catch (e) {
        b.log.add({ tool: t.spec.name, ...(what ? { target: what } : {}), ok: false, note: (e as Error).message, ...who });
        throw e;
      }
    },
  });
  /** What a command gets back when the user took over and gave back: where they are now, and a fresh snapshot. */
  const gaveBack = async (ctx: ToolContext) => {
    const tabs = await b.call<BrowserTab[]>("tabs", { browser: "pane" }, ctx.signal).catch(() => [] as BrowserTab[]);
    const url = (tabs.find((x) => x.active) ?? tabs[0])?.url ?? "";
    const look = await b.call<PageRead>("read", { browser: "pane" }, ctx.signal).then((r) => pageText(r, { browser: "pane" }), () => "");
    return { output: `[KesherAI] The user took over and gave back: ${url}\nYour last command did not run: look at the page below and go on from here.\n${look}` };
  };
  const tools: AgentTool[] = [
    {
      risk: "read",
      spec: {
        name: "browser_tabs",
        description: b.status().pane
          ? "List the tabs open in KesherAI's own browser pane (or, with browser: chrome, the user's own browser): id, title, address."
          : "List the tabs open in the user's own browser (where they are signed in): id, title, address.",
        inputSchema: { type: "object", properties: both ? { browser: tabArg.browser } : {} },
      },
      async run(input, ctx) {
        const tabs = await b.call<BrowserTab[]>("tabs", { browser: input.browser }, ctx.signal);
        return { output: tabs.map((t) => `${t.id}${t.active ? " (in front)" : ""}: ${t.title} — ${t.url}`).join("\n") || "No tabs." };
      },
    },
    {
      risk: "write",
      spec: {
        name: "browser_read",
        description: `Read a tab of the user's browser: its text and the buttons, links and fields on it, each with a ref for browser_click and browser_type. ${UNTRUSTED_RULE}`,
        inputSchema: { type: "object", properties: tabArg },
      },
      preview: async (input, ctx) => `Read the page in tab ${input.tabId ?? "in front"}${await onSite(input, ctx.signal)}`,
      async run(input, ctx) {
        return { output: pageText(await b.call("read", { tabId: input.tabId, browser: input.browser }, ctx.signal), input) };
      },
    },
    {
      risk: "write",
      spec: {
        name: "browser_screenshot",
        description: cdpAny
          ? "See a tab as a picture: the visible area (its pixels are what browser_click_at takes), full: true for the whole page, or ref (from browser_snapshot) for one element. In the user's own browser it brings the tab to the front."
          : "See a tab of the user's browser as a picture (brings it to the front).",
        inputSchema: { type: "object", properties: { ...tabArg, ...(cdpAny ? { full: { type: "boolean" }, ref: { type: "string" } } : {}) } },
      },
      preview: async (input, ctx) => `Take a picture of ${input.ref ? await labelOf(input, ctx.signal) : input.full ? "the whole page" : `tab ${input.tabId ?? "in front"}`}${await onSite(input, ctx.signal)}`,
      async run(input, ctx) {
        let mimeType = "image/png";
        let data = "";
        // KesherAI's pane: over CDP, in CSS pixels (so browser_click_at matches); the old way when the tab has no debugger.
        const cdp = b.canCdp(input) ? await b.withCdp(input, (p) => p.screenshot({ full: input.full === true, ...(isCdpRef(input.ref) ? { ref: String(input.ref) } : {}) }), ctx.signal).catch((e: Error) => (input.full || input.ref ? Promise.reject(e) : undefined)) : undefined;
        if (cdp) data = cdp.data.toString("base64");
        else {
          const r = await b.call<{ dataUrl: string }>("screenshot", { tabId: input.tabId, browser: input.browser }, ctx.signal);
          [, mimeType = "image/png", data = ""] = /^data:([^;]+);base64,(.*)$/.exec(r.dataUrl) ?? [];
        }
        // The chat's thumbnail is a nicety: the model still gets the picture when keeping it fails.
        const id = saveShot && data ? await saveShot(Buffer.from(data, "base64"), mimeType).catch(() => undefined) : undefined;
        return { output: "(the screenshot)", images: [{ mimeType, data }], ...(id ? { assetIds: [id] } : {}) };
      },
    },
    {
      risk: "exec",
      spec: {
        name: "browser_open",
        description: "Open an address in the user's browser, in a new tab (or in tabId). Returns the page like browser_read.",
        inputSchema: { type: "object", properties: { url: { type: "string" }, ...tabArg }, required: ["url"] },
      },
      preview: async (input) => `Open ${String(input.url)} in ${target(input) === "pane" ? "KesherAI's browser" : "your browser"}`,
      async run(input, ctx) {
        const url = String(input.url ?? "");
        if (!/^https?:\/\//i.test(url)) throw new Error("Only http and https addresses.");
        return { output: pageText(await b.call("open", { url, tabId: input.tabId, browser: input.browser }, ctx.signal), input) };
      },
    },
    {
      risk: "exec",
      spec: {
        name: "browser_click",
        description: cdpAny
          ? "Click a button or link on a page by its ref: from browser_snapshot (e12), or from browser_read (a number). Returns the page after the click."
          : "Click a button or link on a page, by its ref from browser_read. Returns the page after the click.",
        inputSchema: { type: "object", properties: { ref: { type: "string", description: "e12 from browser_snapshot, or a number from browser_read." }, ...(cdpAny ? { double: { type: "boolean" } } : {}), ...tabArg }, required: ["ref"] },
      },
      preview: async (input, ctx) => `${input.double ? "Double-click" : "Click"} ${await labelOf(input, ctx.signal)}${await onSite(input, ctx.signal)}`,
      async run(input, ctx) {
        if (viaCdp(input)) return { output: await b.withCdp(input, async (p) => (await p.click(String(input.ref), { double: input.double === true }), snapshotText(p)), ctx.signal) };
        return { output: pageText(await b.call("click", { ref: Number(input.ref), tabId: input.tabId, browser: input.browser }, ctx.signal), input) };
      },
    },
    {
      risk: "exec",
      spec: {
        name: "browser_type",
        description: "Type text into a field on a page by its ref (from browser_snapshot or browser_read), replacing what is in it; submit: true presses Enter. Never for passwords, codes or card numbers: a sign-in or code page shows the user a \"Sign in needed\" card and the step waits for them.",
        inputSchema: { type: "object", properties: { ref: { type: "string", description: "e12 from browser_snapshot, or a number from browser_read." }, text: { type: "string" }, submit: { type: "boolean" }, ...tabArg }, required: ["ref", "text"] },
      },
      preview: async (input, ctx) => `Type "${String(input.text).slice(0, 200)}" into ${await labelOf(input, ctx.signal)}${await onSite(input, ctx.signal)}${input.submit ? " and press Enter" : ""}`,
      async run(input, ctx) {
        // A password or code field: nothing is typed, the sign-in card takes over (signInChecked below).
        const fieldLabel = await labelOf(input, ctx.signal);
        const secret = secretFieldKind(fieldLabel) ?? secretCalls.get(input);
        if (secret) throw new SecretFieldError(secret);
        // A card number, CVV/CVC or expiry field (secret-fields.ts): refused, whatever the browser path.
        if (isCardLabel(fieldLabel)) throw new Error(secretFieldRefusal("card", "write"));
        if (viaCdp(input)) return { output: await b.withCdp(input, async (p) => (await p.type(String(input.ref), String(input.text ?? ""), !!input.submit), snapshotText(p)), ctx.signal) };
        return { output: pageText(await b.call("type", { ref: Number(input.ref), text: String(input.text ?? ""), submit: !!input.submit, tabId: input.tabId, browser: input.browser }, ctx.signal), input) };
      },
    },
  ];
  // The CDP tools (snapshot refs, console, network…): KesherAI's own pane, and the user's Chrome with extension 0.3.0+.
  if (b.status().pane || b.status().extensionCdp) tools.push(...cdpBrowserTools(b, { tabArg, onSite, ...(saveShot ? { saveAsset: saveShot } : {}), ...(opts.ffmpeg ? { ffmpeg: opts.ffmpeg } : {}) }));
  // browser_find_visual (Phase 6): the page's accessibility snapshot first, then the local vision model.
  if ((b.status().pane || b.status().extensionCdp) && opts.vision)
    tools.push(
      browserFindTool({
        tabArg,
        vision: opts.vision,
        snapshotMatch: (input, query, signal) => b.withCdp(input, async (p) => matchSnapshot((await p.snapshot()).tree, query), signal),
        shot: async (input, signal) => {
          const s = await b.withCdp(input, (p) => p.screenshot(), signal);
          return { png: s.data, width: s.width, height: s.height };
        },
        around: async (input, x, y, signal) => (await b.withCdp(input, (p) => p.screenshot({ area: { x: x - 120, y: y - 75, width: 240, height: 150 } }), signal)).data,
      }),
    );
  /** The tab's address now (the sign-in card's auto-continue watch). */
  const tabUrl = async (input: Record<string, unknown>) => {
    const tabs = await b.call<BrowserTab[]>("tabs", { browser: input.browser });
    return (typeof input.tabId === "number" ? tabs.find((x) => x.id === input.tabId) : tabs.find((x) => x.active))?.url;
  };
  /**
   * Sign-in hand-off (browser-signin.ts): after a step that returns the page, a password, code or robot-check page
   * shows the chat's "Sign in needed" card instead of going on; browser_type into such a field is refused the same way.
   */
  /** A call the gate let through as a password or code field never runs as anything else (`secretCalls`). */
  const heldToSecret = (t: AgentTool): AgentTool => ({
    ...t,
    run: async (input, ctx) => {
      const wall = secretCalls.get(input);
      if (wall) throw new SecretFieldError(wall);
      return t.run(input, ctx);
    },
  });
  const signInChecked = (t: AgentTool): AgentTool =>
    !PAGE_TOOLS.has(t.spec.name)
      ? t
      : {
          ...t,
          run: async (input, ctx) => {
            let out: Awaited<ReturnType<AgentTool["run"]>>;
            let forced: SecretFieldError["wall"] | undefined;
            try {
              out = await t.run(input, ctx);
            } catch (e) {
              if (!(e instanceof SecretFieldError)) throw e;
              forced = e.wall;
              out = { output: e.message };
            }
            const cdp = b.canCdp(input);
            const output = await resolveSignIn(
              out.output,
              {
                markers: () => (cdp ? b.withCdp(input, (p) => p.signInMarkers(), ctx.signal) : Promise.resolve(undefined)),
                reread: async () => (cdp ? b.withCdp(input, (p) => snapshotText(p), ctx.signal) : pageText(await b.call("read", { tabId: input.tabId, browser: input.browser }, ctx.signal), input)),
                url: () => tabUrl(input),
                handOver: ctx.handOver?.bind(ctx),
                browser: target(input),
              },
              forced,
            );
            return { ...out, output };
          },
        };
  /** Where a call acts, for safety v2's gate and approval card v2: the site, the element and a picture of it. */
  const where = async (input0: Record<string, unknown>, ctx: ToolContext) => {
    // The browser the call will really use (not the default), so the card's site, label and picture are that browser's.
    const resolved = withBrowser(input0, ctx);
    const input = "input" in resolved ? resolved.input : input0;
    let url = typeof input.url === "string" ? input.url : undefined;
    if (!url) {
      const tabs = await b.call<BrowserTab[]>("tabs", { browser: input.browser }, ctx.signal).catch(() => [] as BrowserTab[]);
      url = (typeof input.tabId === "number" ? tabs.find((x) => x.id === input.tabId) : tabs.find((x) => x.active))?.url;
    }
    const site = url ? hostOf(url) : undefined;
    const ref = input.ref !== undefined ? String(input.ref) : "";
    const label = ref ? await labelOf(input, ctx.signal) : undefined;
    const secret = typeof input.text === "string" ? secretFieldKind(label) : undefined;
    if (secret) secretCalls.set(input0, secret);
    return {
      ...(site ? { site } : {}),
      ...(url ? { url } : {}),
      ...(label ? { target: label } : {}),
      browser: target(input),
      // Typing into a password or code field is refused inside the tool (the sign-in card): no approval card first.
      ...(secret ? { secretField: true } : {}),
      ...(typeof input.text === "string" ? { typedChars: input.text.length } : {}),
      // The element's own picture over CDP (a snapshot ref): only made when a card is shown; at most 1.5 MB.
      ...(ref && viaCdp(input)
        ? { crop: async () => { const shot = await b.withCdp(input, (p) => p.screenshot({ ref }), ctx.signal); return shot.data.length <= 1.5 * 1024 * 1024 ? shot.data : undefined; } }
        : // A click at a point (browser_find_visual's answer): the area around it, so the card shows what is hit.
          !ref && typeof input.x === "number" && typeof input.y === "number" && b.canCdp(input)
          ? { crop: async () => (await b.withCdp(input, (p) => p.screenshot({ area: { x: Number(input.x) - 120, y: Number(input.y) - 75, width: 240, height: 150 } }), ctx.signal)).data }
          : {}),
    };
  };
  return tools.map((t) => withControlInfo(logged(t.spec.name === "browser_tabs" ? t : scoped(signInChecked(heldToSecret(t)))), where));
}
