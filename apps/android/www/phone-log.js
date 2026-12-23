/* global window, localStorage, navigator, console */
// The phone app's log (Roee 14.12): what the app did and what failed, the last 400 lines in this phone's storage,
// so it can be sent to the computer (Settings › Phone log) or shared (e-mail). No chat text, no addresses with their
// query, no keys: each line is cleaned before it is kept. Load it right after crash-note.js in each phone page.
(function () {
  "use strict";
  const KEY = "kesherai-phone-log";
  const MAX = 400;

  /** Takes personal data out of a line: e-mails, tokens and keys, a URL's query, long numbers and long strings. */
  function clean(text) {
    return String(text ?? "")
      .slice(0, 500)
      .replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "<email>")
      .replace(/\b(Bearer|token|key|apikey|api_key|password|secret)(["']?[=: ]+["']?)[^\s&"',}]+/gi, "$1$2<hidden>")
      // Provider keys by their own shape, wherever they stand (some are shorter than the long-string rule below).
      .replace(/\b(AIza[\w-]{20,}|(sk|gsk|xai)[-_][\w-]{10,})/g, "<hidden>")
      .replace(/(https?:\/\/[^\s?#"']+)\?[^\s"']*/g, "$1?<query>")
      .replace(/\+?\d[\d -]{8,}\d/g, "<number>")
      .replace(/\b[A-Za-z0-9+/_-]{40,}={0,2}/g, "<long string>");
  }

  /**
   * The log over a storage (localStorage on the phone; a stub in tests).
   * @param {{ getItem(k: string): string | null, setItem(k: string, v: string): void, removeItem?(k: string): void }} store
   * @param {() => number} [now]
   */
  function create(store, now = Date.now) {
    const read = () => { try { const a = JSON.parse(store.getItem(KEY) || "[]"); return Array.isArray(a) ? a : []; } catch { return []; } };
    /** Adds one line: where it came from ("nano", "live", "chat"…) and what happened (never the user's words). */
    function add(tag, message) {
      const t = new Date(now());
      const line = `${t.toISOString().slice(5, 19).replace("T", " ")} [${String(tag).slice(0, 16)}] ${clean(message)}`;
      const all = read();
      all.push(line);
      try { store.setItem(KEY, JSON.stringify(all.slice(-MAX))); } catch { /* storage full: the log is not worth more */ }
      return line;
    }
    return { add, lines: read, text: () => read().join("\n"), clear: () => store.removeItem?.(KEY) };
  }

  if (typeof window === "undefined") { globalThis.kesherPhoneLogFactory = { create, clean }; return; }
  const log = create(localStorage);
  window.kesherLog = log;
  const page = String(window.location?.pathname || "").split("/").pop();
  log.add("app", `open ${page} · ${String(navigator.userAgent || "").replace(/^.*?\(([^)]*)\).*$/, "$1").slice(0, 80)}`);
  window.addEventListener("error", (e) => log.add("error", `${e.message || "error"} @ ${String(e.filename || "").split("/").pop()}:${e.lineno || 0}`));
  window.addEventListener("unhandledrejection", (e) => log.add("error", `unhandled: ${e.reason?.message || e.reason || "?"}`));
  for (const level of ["error", "warn"]) {
    const orig = console[level].bind(console);
    console[level] = (...args) => { try { log.add(level, args.map((a) => (a instanceof Error ? a.message : typeof a === "string" ? a : JSON.stringify(a)?.slice(0, 200))).join(" ")); } catch { /* never break logging */ } orig(...args); };
  }
})();
