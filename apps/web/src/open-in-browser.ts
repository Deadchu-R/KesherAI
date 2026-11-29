/**
 * Opening a web page from KesherAI's UI, privately when that is really possible (WORK_LIST travel T7).
 *
 * - In the desktop app (not remote): a new private tab in KesherAI's own browser pane: a fresh in-memory session with
 *   no shared cookies, cleared when its last tab closes (apps/desktop/src/private-session.ts). The pane opens beside
 *   the chat (`SHOW_BROWSER_EVENT`).
 * - Anywhere else (the phone, remote, a plain browser, an older app): the page opens normally in a new tab with
 *   `noopener,noreferrer`, and the button says "Open on the site": no false incognito claim.
 * - Only http(s) addresses, never file:, javascript:, data: or the like.
 */
import { isRemote } from "./api";

/** Sent on `window` when a page was opened in KesherAI's browser pane: the open chat shows the pane. */
export const SHOW_BROWSER_EVENT = "kesher:show-browser";

/** How a page will open: in a private tab of KesherAI's browser, or plainly in a new tab of the system browser. */
export type BrowserChoice = "private" | "plain";

/** The parts of the desktop bridge this needs (library.ts DesktopBridge.browser). */
interface PaneBridge {
  call(cmd: string, arg?: unknown): Promise<unknown>;
  privateTabs?: boolean;
}

/**
 * Whether an address may be opened: http(s) only.
 *
 * @returns The normalized address, or undefined.
 */
export function webUrl(url: unknown): string | undefined {
  if (typeof url !== "string" || !url.trim() || url.length > 4000) return undefined;
  try {
    const u = new URL(url.trim());
    return (u.protocol === "https:" || u.protocol === "http:") && u.hostname && !u.username && !u.password ? u.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * How a page asked to open privately will open.
 *
 * @param env.remote - Running on another screen (phone, another computer) connected to the PC.
 * @param env.bridge - The desktop app's browser pane bridge, when there is one.
 */
export function browserChoice(env: { remote: boolean; bridge?: PaneBridge }): BrowserChoice {
  return !env.remote && env.bridge?.privateTabs === true ? "private" : "plain";
}

function paneBridge(): PaneBridge | undefined {
  return (window as unknown as { kesherDesktop?: { browser?: PaneBridge } }).kesherDesktop?.browser;
}

/** How a private open will go on this screen (for the button's words). */
export function privateChoice(): BrowserChoice {
  return browserChoice({ remote: isRemote(), bridge: paneBridge() });
}

/**
 * Opens a web page.
 *
 * @param url - An http(s) address (anything else is refused).
 * @param opts.private - In a private tab of KesherAI's browser when this screen can; else plainly in a new tab.
 * @returns How it opened, or undefined when the address was refused.
 * @throws When the desktop app refuses the address.
 */
export async function openInBrowser(url: string, opts: { private?: boolean } = {}): Promise<BrowserChoice | undefined> {
  const href = webUrl(url);
  if (!href) return undefined;
  const bridge = paneBridge();
  if (opts.private && bridge && browserChoice({ remote: isRemote(), bridge }) === "private") {
    const r = (await bridge.call("private", href)) as { error?: string } | true;
    if (r !== true && r?.error) throw new Error(r.error);
    window.dispatchEvent(new Event(SHOW_BROWSER_EVENT));
    return "private";
  }
  window.open(href, "_blank", "noopener,noreferrer");
  return "plain";
}

/** Sent on `window` when the browser page is already open and should start its live view (see {@link showBrowserPage}). */
export const BROWSER_START_EVENT = "kesher:browser-start";
const START_KEY = "kesher:browser-start";

/**
 * Goes to the Browser page (`#/browser`) for something the user just asked to see there, e.g. "Open Gemini". On the phone
 * the page starts its live view of the PC's browser at once (the user's tap was the start); the address the PC's pane is on
 * is in the page's address bar. Call it after the PC's pane was sent to the address.
 */
export function showBrowserPage(): void {
  try {
    sessionStorage.setItem(START_KEY, "1");
  } catch {
    // Storage blocked: the page just opens and the phone taps its own start button.
  }
  if (location.hash === "#/browser") window.dispatchEvent(new Event(BROWSER_START_EVENT));
  else location.hash = "#/browser";
}

/** @returns Whether {@link showBrowserPage} asked for a live start since the last call (read once). */
export function takeBrowserStart(): boolean {
  try {
    const v = sessionStorage.getItem(START_KEY) === "1";
    sessionStorage.removeItem(START_KEY);
    return v;
  } catch {
    return false;
  }
}
