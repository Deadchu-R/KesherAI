/* global window, localStorage */
// The phone pages' crash breadcrumb: the last script error (or a promise nobody caught) is kept in this phone's
// localStorage with its page and time, so after the app closes by itself Settings can say what went wrong last.
// Kept on the phone only: nothing is sent anywhere. The native side keeps its own crash files (KesherNotify.crashLog,
// the last three in the app's private files) and Settings shows the newest of those too.
// Load it first in each phone page (index.html, local.html, cloud.html), before the page's own scripts.
(function () {
  "use strict";
  const KEY = "kesherai-last-error";
  const SEEN = "kesherai-last-error-seen";
  /** Messages that are noise, not faults (the browser's own warnings, a stopped request, other sites' scripts). */
  const NOISE = /ResizeObserver loop|^Script error\.?$|AbortError|The user aborted|signal is aborted/i;

  /**
   * The breadcrumb over a storage (localStorage on the phone; a stub in tests).
   * @param {{ getItem(k: string): string | null, setItem(k: string, v: string): void }} store
   * @param {() => number} [now]
   */
  function create(store, now = Date.now) {
    /** Keeps one error: { at, page, message, stack } (cut short; the page without its query, which may hold ids). */
    function record(message, stack, page) {
      const text = String(message ?? "").slice(0, 300);
      if (!text || NOISE.test(text)) return null;
      const entry = { at: now(), page: String(page ?? "").split(/[?#]/)[0].slice(0, 80), message: text, stack: String(stack ?? "").slice(0, 1500) };
      try { store.setItem(KEY, JSON.stringify(entry)); } catch { /* storage full or blocked: nothing to keep */ }
      return entry;
    }
    /** The last error kept, or null (also null for a broken entry). */
    function last() {
      try {
        const e = JSON.parse(store.getItem(KEY) || "null");
        return e && typeof e.at === "number" && typeof e.message === "string" ? e : null;
      } catch {
        return null;
      }
    }
    /** Whether an item with this id (a JS error's time, a native crash file's name) was dismissed in Settings. */
    const seen = (id) => (store.getItem(SEEN) || "").split("|").includes(String(id));
    /** Marks items as dismissed (keeps the last few ids only). */
    function dismiss(...ids) {
      const all = [...(store.getItem(SEEN) || "").split("|").filter(Boolean), ...ids.map(String)].slice(-6);
      try { store.setItem(SEEN, all.join("|")); } catch { /* ignore */ }
    }
    /**
     * What Settings shows: the JS error and the native crash file that were not dismissed (each may be null).
     * @param {{ name?: string, at?: number, text?: string } | null | undefined} nativeCrash KesherNotify.crashLog()
     */
    function pending(nativeCrash) {
      const js = last();
      const nat = nativeCrash && nativeCrash.name && nativeCrash.text ? nativeCrash : null;
      return { js: js && !seen(js.at) ? js : null, native: nat && !seen(nat.name) ? nat : null };
    }
    return { record, last, seen, dismiss, pending };
  }

  /** Listens for the page's uncaught errors and rejections (once per page). */
  function install(win, crumb) {
    if (!win || win.__kesherCrashNote) return;
    win.__kesherCrashNote = true;
    const page = () => win.location?.pathname?.split("/").pop() || "";
    win.addEventListener("error", (e) => {
      // A failed <img> or <script> load also fires "error" here, without a message: not a fault of the page.
      if (!e || !e.message) return;
      crumb.record(e.message, e.error?.stack || `${e.filename || ""}:${e.lineno || 0}:${e.colno || 0}`, page());
    });
    win.addEventListener("unhandledrejection", (e) => {
      const r = e?.reason;
      crumb.record(r?.message ?? String(r), r?.stack ?? "", page());
    });
  }

  const api = { create, install, KEY, SEEN };
  globalThis.kesherCrashNote = api;
  if (typeof window !== "undefined" && typeof localStorage !== "undefined") {
    try {
      api.crumb = create(localStorage);
      install(window, api.crumb);
    } catch {
      // no storage: no breadcrumb, the page still works
    }
  }
})();
