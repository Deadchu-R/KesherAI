/**
 * The phone's own copy of the PC's history (task r-20261203-17): chats, inbox tasks and research results kept in the
 * browser's IndexedDB, so they can be read on the phone when the PC is off or out of reach.
 *
 * Only deltas travel: {@link syncHistory} asks the PC for the changes after its last cursor
 * (`GET /api/history/changes?since=N`, packages/core/src/routes/history.ts) through the same `api()` channel as every
 * other request (the home network or the access-from-anywhere link; nothing new goes through the Kesher Cloud hub),
 * applies the written items and the tombstones, and moves the cursor. The full list is sent only on the first sync.
 * The copy is capped
 * ({@link HISTORY_CACHE_MAX_ROWS} rows, about {@link HISTORY_CACHE_MAX_BYTES} of text; the oldest go first) and can be
 * cleared from Settings › Phone. Incognito and test chats are never in the PC's history, so never here either.
 *
 * The storage is behind {@link HistoryCacheBackend}, so the logic is tested with {@link memoryHistoryCache} in Node.
 */

import { api, isRemote } from "./api";
import { onReach } from "./server-busy";

/** What a history row holds (as the PC's history-db.ts). */
export type HistoryKind = "chat" | "task" | "research";

/** One item as the PC sends it in the change feed. */
export interface HistoryItem {
  kind: HistoryKind;
  id: string;
  title: string;
  updatedAt: string;
  text: string;
  meta?: Record<string, unknown>;
}

/** One entry of the PC's change feed: a written item, or a tombstone. */
export interface HistoryChange {
  seq: number;
  kind: HistoryKind;
  id: string;
  deleted?: true;
  item?: HistoryItem;
}

/** One page of the PC's change feed. */
export interface HistoryChangesPage {
  changes: HistoryChange[];
  next: number;
  more: boolean;
  /** The newest change number on the PC (a bigger cursor here means another or a recreated history). */
  last?: number;
}

/** One kept row: the item, its key (`kind/id`), its change number and its size. */
export interface CachedHistoryRow extends HistoryItem {
  key: string;
  seq: number;
  /** About how many characters it holds (title, text, meta), for the cap. */
  size: number;
}

/** Where the sync stands. */
export interface HistoryCacheMeta {
  /** The last change number applied. */
  cursor: number;
  /** When the last sync ended well (ms since 1970). */
  syncedAt?: number;
}

/** Where the rows and the cursor are kept. */
export interface HistoryCacheBackend {
  /** The cursor and the last sync's time. */
  getMeta(): Promise<HistoryCacheMeta | undefined>;
  /**
   * Saves the cursor and the last sync's time.
   *
   * @param m - The new state.
   */
  setMeta(m: HistoryCacheMeta): Promise<void>;
  /**
   * Adds or replaces rows and removes others, in one go.
   *
   * @param put - Rows to write.
   * @param del - Keys (`kind/id`) to remove.
   */
  write(put: CachedHistoryRow[], del: string[]): Promise<void>;
  /** Every row without its text (key, date, size), for the cap and the list. */
  heads(): Promise<Array<Omit<CachedHistoryRow, "text">>>;
  /**
   * One row with its text.
   *
   * @param key - `kind/id`.
   */
  get(key: string): Promise<CachedHistoryRow | undefined>;
  /** Removes every row and the cursor. */
  clear(): Promise<void>;
  /** Calls `fn` for every kept row, one at a time (a search reads the texts without holding them all). */
  each(fn: (row: CachedHistoryRow) => void): Promise<void>;
}

/** The most rows kept on the phone. */
export const HISTORY_CACHE_MAX_ROWS = 5000;
/** About the most text kept on the phone (characters, roughly bytes for Latin, half for Hebrew). */
export const HISTORY_CACHE_MAX_BYTES = 50 * 1024 * 1024;

/**
 * The key of a row.
 *
 * @param kind - Its kind.
 * @param id - Its id.
 */
export function historyKey(kind: HistoryKind, id: string): string {
  return `${kind}/${id}`;
}

/**
 * Applies one page of the change feed: written items become rows, tombstones remove theirs. A later change of the same
 * item in the page wins.
 *
 * @param changes - The page's changes, oldest first.
 * @returns The rows to write and the keys to remove.
 */
export function planChanges(changes: HistoryChange[]): { put: CachedHistoryRow[]; del: string[] } {
  const last = new Map<string, HistoryChange>();
  for (const c of changes) last.set(historyKey(c.kind, c.id), c);
  const put: CachedHistoryRow[] = [];
  const del: string[] = [];
  for (const [key, c] of last) {
    if (c.deleted || !c.item) del.push(key);
    else put.push({ ...c.item, key, seq: c.seq, size: c.item.title.length + c.item.text.length + (c.item.meta ? JSON.stringify(c.item.meta).length : 0) });
  }
  return { put, del };
}

/**
 * Which rows to drop so the copy stays within its cap: the oldest (by when the item changed) beyond the row count or
 * the size.
 *
 * @param heads - Every row's key, date and size.
 * @param maxRows - The most rows.
 * @param maxBytes - The most characters in all.
 * @returns The keys to drop.
 */
export function overCap(heads: Array<Pick<CachedHistoryRow, "key" | "updatedAt" | "size">>, maxRows = HISTORY_CACHE_MAX_ROWS, maxBytes = HISTORY_CACHE_MAX_BYTES): string[] {
  const newest = [...heads].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  const drop: string[] = [];
  let bytes = 0;
  newest.forEach((h, i) => {
    bytes += h.size;
    if (i >= maxRows || bytes > maxBytes) drop.push(h.key);
  });
  return drop;
}

/** What {@link syncHistory} did. */
export interface HistorySyncResult {
  /** Pages read. */
  pages: number;
  /** Rows written and removed. */
  put: number;
  removed: number;
  /** The cursor after the sync. */
  cursor: number;
}

/**
 * Pulls the PC's history changes after the kept cursor, page by page until there are no more, applies them, keeps
 * the cap and saves the cursor after each page (a sync cut halfway goes on from there next time).
 *
 * @param store - Where the copy is kept.
 * @param fetchPage - Reads one page of `/api/history/changes` after a cursor.
 * @param now - The clock (tests pass their own).
 * @returns What was done.
 */
export async function syncHistory(store: HistoryCacheBackend, fetchPage: (since: number) => Promise<HistoryChangesPage>, now: () => number = Date.now): Promise<HistorySyncResult> {
  const meta = (await store.getMeta()) ?? { cursor: 0 };
  let cursor = meta.cursor;
  const result: HistorySyncResult = { pages: 0, put: 0, removed: 0, cursor };
  for (let guard = 0; guard < 1000; guard++) {
    const page = await fetchPage(cursor);
    result.pages++;
    // The cursor is past the PC's newest change: this copy came from another (or a recreated) history. Start again.
    if (cursor > 0 && typeof page.last === "number" && cursor > page.last) {
      await store.clear();
      cursor = 0;
      continue;
    }
    const { put, del } = planChanges(page.changes);
    if (put.length || del.length) await store.write(put, del);
    result.put += put.length;
    result.removed += del.length;
    const before = cursor;
    cursor = Math.max(cursor, page.next);
    await store.setMeta({ cursor, syncedAt: meta.syncedAt });
    // A page that did not move the cursor ends the sync (never a loop on a PC that answers oddly).
    if (!page.more || cursor <= before) break;
  }
  const drop = overCap(await store.heads());
  if (drop.length) await store.write([], drop);
  result.removed += drop.length;
  result.cursor = cursor;
  await store.setMeta({ cursor, syncedAt: now() });
  return result;
}

/** One hit of a search in the kept copy: the item without its text, and the words around the first match. */
export interface HistoryHit {
  kind: HistoryKind;
  id: string;
  title: string;
  updatedAt: string;
  snippet?: string;
}

/**
 * Searches the kept copy (the PC is out of reach): every word of the query must be in the title or the text, in any
 * letter case. Newest first.
 *
 * @param store - Where the copy is kept.
 * @param query - The words to find; an empty query finds nothing.
 * @param limit - The most hits to give.
 * @returns The hits, each with a short piece of text around the first word found in the text.
 */
export async function searchCached(store: HistoryCacheBackend, query: string, limit = 20): Promise<HistoryHit[]> {
  const words = query.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: HistoryHit[] = [];
  await store.each((r) => {
    const text = r.text.toLocaleLowerCase();
    const both = `${r.title.toLocaleLowerCase()}\n${text}`;
    if (!words.every((w) => both.includes(w))) return;
    const at = words.map((w) => text.indexOf(w)).find((i) => i >= 0);
    const snippet = at === undefined ? undefined : r.text.slice(Math.max(0, at - 30), at + 90).replace(/\s+/g, " ").trim();
    hits.push({ kind: r.kind, id: r.id, title: r.title, updatedAt: r.updatedAt, ...(snippet ? { snippet } : {}) });
  });
  return hits.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit);
}

/** A copy kept in memory (tests, and browsers without IndexedDB). */
export function memoryHistoryCache(): HistoryCacheBackend & { rows: Map<string, CachedHistoryRow> } {
  const rows = new Map<string, CachedHistoryRow>();
  let meta: HistoryCacheMeta | undefined;
  return {
    rows,
    getMeta: async () => meta,
    setMeta: async (m) => void (meta = { ...m }),
    write: async (put, del) => {
      for (const k of del) rows.delete(k);
      for (const r of put) rows.set(r.key, r);
    },
    heads: async () => [...rows.values()].map(({ text: _text, ...h }) => h),
    get: async (key) => rows.get(key),
    each: async (fn) => rows.forEach((r) => fn(r)),
    clear: async () => {
      rows.clear();
      meta = undefined;
    },
  };
}

/** The browser's IndexedDB ("kesher-history": "rows" by key, "meta" with the cursor). */
export function idbHistoryCache(): HistoryCacheBackend {
  let opened: Promise<IDBDatabase> | undefined;
  const open = () =>
    (opened ??= new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open("kesher-history", 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("rows", { keyPath: "key" });
        r.result.createObjectStore("meta");
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  const run = async <T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> => {
    const t = (await open()).transaction(stores, mode);
    const req = fn(t);
    return new Promise<T>((res, rej) => {
      t.oncomplete = () => res(req ? req.result : (undefined as T));
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  };
  return {
    getMeta: () => run<HistoryCacheMeta | undefined>(["meta"], "readonly", (t) => t.objectStore("meta").get("sync") as IDBRequest<HistoryCacheMeta | undefined>),
    setMeta: (m) => run(["meta"], "readwrite", (t) => void t.objectStore("meta").put(m, "sync")),
    write: (put, del) =>
      run(["rows"], "readwrite", (t) => {
        const s = t.objectStore("rows");
        for (const k of del) s.delete(k);
        for (const r of put) s.put(r);
      }),
    heads: async () => {
      // A cursor walk, so the texts are not all held at once.
      const out: Array<Omit<CachedHistoryRow, "text">> = [];
      await run(["rows"], "readonly", (t) => {
        const req = t.objectStore("rows").openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return;
          const { text: _text, ...h } = c.value as CachedHistoryRow;
          out.push(h);
          c.continue();
        };
      });
      return out;
    },
    get: (key) => run<CachedHistoryRow | undefined>(["rows"], "readonly", (t) => t.objectStore("rows").get(key) as IDBRequest<CachedHistoryRow | undefined>),
    each: (fn) =>
      run(["rows"], "readonly", (t) => {
        const req = t.objectStore("rows").openCursor();
        req.onsuccess = () => {
          const c = req.result;
          if (!c) return;
          fn(c.value as CachedHistoryRow);
          c.continue();
        };
      }),
    clear: () =>
      run(["rows", "meta"], "readwrite", (t) => {
        t.objectStore("rows").clear();
        t.objectStore("meta").clear();
      }),
  };
}

let shared: HistoryCacheBackend | undefined;
/** The page's copy (IndexedDB, or memory where the browser has none). */
export function historyCache(): HistoryCacheBackend {
  return (shared ??= typeof indexedDB === "undefined" ? memoryHistoryCache() : idbHistoryCache());
}

/** The least time between two background syncs (ms). */
export const HISTORY_SYNC_EVERY_MS = 5 * 60_000;

let running: Promise<HistorySyncResult> | undefined;
let lastRun = 0;
const syncListeners = new Set<() => void>();

/**
 * Syncs the page's copy with the PC now (one sync at a time; a call during a sync gets that sync's result).
 *
 * @returns What was done.
 */
export function syncHistoryNow(): Promise<HistorySyncResult> {
  running ??= syncHistory(historyCache(), (since) => api<HistoryChangesPage>(`/api/history/changes?since=${since}`, { cache: "no-store" }))
    .finally(() => {
      running = undefined;
      lastRun = Date.now();
      for (const fn of syncListeners) fn();
    });
  return running;
}

/**
 * Listens for the end of each sync (to show the new "last synced" time).
 *
 * @param fn - Called after a sync, good or failed.
 * @returns A function that stops listening.
 */
export function onHistorySync(fn: () => void): () => void {
  syncListeners.add(fn);
  return () => syncListeners.delete(fn);
}

/**
 * On the phone (a page opened with a pairing token), keeps the copy in step: one sync when the app opens, one when
 * the PC answers again after being out of reach, and one every few minutes while the page is open and shown. Nothing
 * runs on the PC itself (it has the history).
 *
 * @returns A function that stops it.
 */
export function startHistorySync(): () => void {
  if (!isRemote()) return () => undefined;
  const maybe = (force = false) => {
    if (!force && Date.now() - lastRun < HISTORY_SYNC_EVERY_MS) return;
    void syncHistoryNow().catch(() => undefined);
  };
  maybe(true);
  const offReach = onReach((s) => s === "ok" && maybe());
  // main.tsx skips long timers while the page is hidden, so a phone in the pocket does not sync.
  const timer = setInterval(() => maybe(), HISTORY_SYNC_EVERY_MS);
  return () => {
    offReach();
    clearInterval(timer);
  };
}
