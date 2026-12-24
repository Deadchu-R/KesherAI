import { api } from "./api";

/** Where the page remembers when it last reloaded itself (one reload per window, never a loop). */
const RELOADED_KEY = "kesher-reloaded";

/** Reloading again sooner than this is a loop, so it is refused. */
export const RELOAD_WINDOW_MS = 30_000;

/** The least time between two version checks of the computer. */
const CHECK_EVERY_MS = 15_000;

/** The part of storage the guard needs (sessionStorage, or a stand-in in tests). */
export interface FlagStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/**
 * Whether an error is a code file that could not load: after an update the new version's files have other names,
 * so a page that still runs the old version asks for files that are gone.
 * @param message - The error's message.
 */
export function isChunkError(message: string): boolean {
  return /dynamically imported module|Importing a module script failed|Loading chunk|Loading CSS chunk|ChunkLoadError|error loading dynamically/i.test(message);
}

/**
 * The reload guard: says yes once per {@link RELOAD_WINDOW_MS} and writes the time down, so a page that keeps
 * failing reloads once and then shows its error instead of reloading forever.
 * @param store - Where the last reload is kept (sessionStorage); missing or broken storage allows the reload.
 * @param now - The time now, in milliseconds.
 * @returns True when the page may reload now.
 */
export function reloadOnce(store: FlagStore | undefined, now = Date.now()): boolean {
  try {
    const last = Number(store?.getItem(RELOADED_KEY) ?? 0);
    if (now - last < RELOAD_WINDOW_MS) return false;
    store?.setItem(RELOADED_KEY, String(now));
  } catch {
    // no storage: reload anyway, once per error
  }
  return true;
}

/**
 * Whether the computer runs another version than the one this page was built from.
 * @param bundled - The version built into this page (empty in development: never differs).
 * @param server - The version the computer reports (empty when it did not answer).
 */
export function versionChanged(bundled: string | undefined, server: string | undefined): boolean {
  return !!bundled && !!server && bundled !== server;
}

/**
 * Whether the computer answers right now. An answer of 500 and up is the internet link saying it is away.
 * @param get - The fetch to ask with.
 */
export async function computerAnswers(get: typeof fetch = fetch): Promise<boolean> {
  try {
    return (await get("/api/hello", { cache: "no-store", signal: AbortSignal.timeout(5000) })).status < 500;
  } catch {
    return false;
  }
}

/**
 * Forgets the page's kept copies (the service worker's cache and the worker itself), so the next load is the
 * computer's own. With the computer away it keeps them: they are all the page has to open with.
 * @param answers - Asks whether the computer answers.
 */
export async function clearShell(answers: () => Promise<boolean> = computerAnswers): Promise<void> {
  if (!(await answers())) return;
  try {
    if ("caches" in globalThis) await Promise.all((await caches.keys()).map((k) => caches.delete(k)));
    if ("serviceWorker" in navigator) await Promise.all((await navigator.serviceWorker.getRegistrations()).map((r) => r.unregister()));
  } catch {
    // clearing is best effort; the reload still brings the new files
  }
}

/**
 * Clears the kept copies and loads the page again, once (see {@link reloadOnce}).
 * @returns False when it did nothing: the computer is away, or it already reloaded a moment ago.
 */
export async function recoverFromStale(): Promise<boolean> {
  // A part that fails to load with the computer away is not an old page: reloading would only lose the kept copies.
  if (!(await computerAnswers())) return false;
  let store: FlagStore | undefined;
  try {
    store = sessionStorage;
  } catch {
    store = undefined;
  }
  if (!reloadOnce(store)) return false;
  await clearShell();
  location.reload();
  return true;
}

/**
 * decodeURIComponent that never throws: a malformed address (a stray "%") is returned as it is instead of
 * crashing the render of the whole app.
 * @param text - A piece of the address.
 */
export function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** Errors already sent in this visit (a page that fails on every render must not send it again and again). */
const reported = new Set<string>();

/**
 * Tells the computer about an error that blanked a page or panel, so it shows in the Health page's faults and in
 * faults.jsonl as kind "web" (the computer redacts secrets and paths). Sent once per error and place; never throws.
 * @param error - What went wrong.
 * @param where - The page (its address hash) or panel it happened in.
 */
export function reportClientError(error: Error, where: string): void {
  const key = `${where}|${error.message}`;
  if (reported.has(key) || reported.size > 50) return;
  reported.add(key);
  void api("/api/faults", {
    method: "POST",
    body: { where: `page ${where}`.slice(0, 80), error: error.message, stack: error.stack ?? "", device: navigator.userAgent.slice(0, 80) },
  }).catch(() => undefined);
}

/**
 * The text "Copy details" puts on the clipboard: what failed, where, which version and browser, and the stack.
 * @param error - What went wrong.
 * @param where - The page or panel.
 * @param version - The app version built into this page (may be empty).
 */
export function errorDetails(error: Error, where: string, version?: string): string {
  return [`KesherAI ${version || "?"} · ${where}`, navigator.userAgent, `${error.name}: ${error.message}`, (error.stack ?? "").split("\n").slice(0, 12).join("\n")].join("\n").trim();
}

/** How long a page may stay "loading" before it says so and offers a reload (a code file that never arrives). */
export const SLOW_LOAD_MS = 15_000;

/**
 * Watches the computer's version: when the phone comes back to the page, or the network returns, and the computer now
 * runs another version, the kept copies are cleared and the page loads again (once).
 * @param bundled - The version this page was built from.
 */
export function watchVersion(bundled: string | undefined): void {
  if (!bundled) return;
  let last = 0;
  const check = async (): Promise<void> => {
    if (document.hidden || Date.now() - last < CHECK_EVERY_MS) return;
    last = Date.now();
    const v = await api<{ version?: string }>("/api/version").catch(() => undefined);
    if (versionChanged(bundled, v?.version)) void recoverFromStale();
  };
  document.addEventListener("visibilitychange", () => void check());
  addEventListener("online", () => void check());
  void check();
}
