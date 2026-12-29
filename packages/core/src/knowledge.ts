import { randomUUID } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { mkdir, open, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative } from "node:path";
import { documentText, type AgentTool } from "@kesher/agent";
import {
  emptyManifest,
  indexBytes,
  IndexWriter,
  legacyEntries,
  readManifest,
  readRecord,
  readVectors,
  records,
  removeOtherGenerations,
  vecPath,
  vectorChunks,
  writeManifest,
  type Manifest,
  type PassageIn,
  type StoredPassage,
} from "./knowledge-store.js";
import { askKesherdRoute, type KesherdPortOptions } from "./kesherd-port.js";
import { HomeNet } from "./home-net.js";

/**
 * Knowledge bases: folders of documents and web pages that the models can
 * search and answer from, with the source of each passage. KesherAI keeps
 * each folder's index up to date (it re-reads files that changed).
 *
 * Search is BM25 over passages of about a thousand characters, with light
 * handling of Hebrew prefixes (ו, ה, ב, ל, מ, ש, כ), so it works without an
 * embedding model and in any language.
 */

/** A knowledge base. */
export interface KnowledgeBase {
  id: string;
  name: string;
  description?: string;
  folders: string[];
  urls: string[];
  createdAt: string;
}

/** A search result. */
export interface KnowledgeHit {
  base: string;
  source: string;
  page: number;
  text: string;
  score: number;
}

/** Pictures, described by the local vision model so they can be found (Msty Studio 2.9 describes its library's pictures too). */
const PIC_EXT: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
/** Pictures described per pass (each is a call to the model; the rest come in the next pass). */
const PICTURES_PER_PASS = 12;
/**
 * New vectors between two checkpoints of a reindex (`<id>.part.json`): a run stopped by a crash or an error resumes
 * from the last one, so at most this many passages are embedded again.
 */
export const CHECKPOINT_VECTORS = 3200;
const MAX_PICTURE = 8 * 1024 * 1024;

const DOC_EXT = new Set([".pdf", ".docx", ".xlsx", ".pptx", ".md", ".markdown", ".txt", ".csv", ".html", ".htm", ".json", ".rtf", ".cs", ".ts", ".js", ".py", ".cpp", ".h", ".hpp", ".rst", ".mdx", ".gd", ".java", ".go", ".rs", ".yaml", ".yml", ".xml", ".ini", ".log"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "Library", "Temp", "obj", "bin", "Binaries", "Intermediate", "DerivedDataCache", "Saved", "dist", "build", ".venv", "venv", "__pycache__"]);
const MAX_FILE = 60 * 1024 * 1024;
const HEB_PREFIX = /^[והבלמשכ]/;
const HEBREW = /^[\u0590-\u05FF]+$/;

/**
 * Splits text into search words: lower case, numbers kept, and Hebrew words
 * also without their prefixes (ו, ה, ב, ל, מ, ש, כ).
 *
 * @param text - Any text.
 * @returns The words.
 */
export function words(text: string): string[] {
  const out: string[] = [];
  for (const w of text.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'_-]*/gu) ?? []) {
    if (w.length < 2 || w.length > 40) continue;
    out.push(w);
    // "והמשחק" is also found as "המשחק" and "משחק"; "בית" stays "בית".
    let rest = w;
    for (let i = 0; i < 2 && HEBREW.test(rest) && HEB_PREFIX.test(rest) && rest.length > 3; i++) {
      rest = rest.slice(1);
      out.push(rest);
    }
  }
  return out;
}

/**
 * Cuts a page into passages of about `size` characters, at paragraph or sentence ends.
 *
 * @param text - The page.
 * @param size - About how long each passage is.
 * @returns The passages.
 */
export function passagesOf(text: string, size = 1000): string[] {
  const clean = text.replace(/\r/g, "").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();
  if (clean.length <= size) return clean ? [clean] : [];
  const out: string[] = [];
  let rest = clean;
  while (rest.length > size) {
    let cut = rest.lastIndexOf("\n\n", size);
    if (cut < size * 0.5) cut = rest.lastIndexOf(". ", size) + 1;
    if (cut < size * 0.5) cut = rest.lastIndexOf(" ", size);
    if (cut < size * 0.5) cut = size;
    out.push(rest.slice(0, cut).trim());
    // A little overlap, so a sentence cut in two is still found.
    rest = rest.slice(Math.max(0, cut - 120));
  }
  if (rest.trim()) out.push(rest.trim());
  return out;
}

const WORD_CHAR = /[\p{L}\p{N}'_-]/u;

/**
 * How often each query word is among `words(lower)`, without splitting the whole text: only the runs of word
 * characters around the places a query word appears are split (every search word is a part of its run).
 */
function termCounts(lower: string, q: string[]): number[] {
  const tf = q.map(() => 0);
  for (let t = 0; t < q.length; t++) {
    const w = q[t]!;
    for (let at = lower.indexOf(w); at >= 0; ) {
      let start = at;
      while (start > 0) {
        // A letter outside the BMP is two units.
        const pair = start > 1 && (lower.codePointAt(start - 2) ?? 0) > 0xffff;
        const c = lower.slice(start - (pair ? 2 : 1), start);
        if (!WORD_CHAR.test(c)) break;
        start -= c.length;
      }
      let end = at + w.length;
      while (end < lower.length) {
        const c = String.fromCodePoint(lower.codePointAt(end)!);
        if (!WORD_CHAR.test(c)) break;
        end += c.length;
      }
      for (const x of words(lower.slice(start, end))) if (x === w) tf[t]!++;
      at = lower.indexOf(w, end);
    }
  }
  return tf;
}

/**
 * Ranks passages for a question with BM25.
 *
 * @param passages - What to search. `wordCount` is `words(text).length` when the caller keeps it, so the text is not
 *   split again at each search.
 * @param query - The question.
 * @param k - How many to return.
 * @returns The best passages with their score.
 */
export function rank<T extends { text: string; wordCount?: number }>(passages: T[], query: string, k = 8): Array<T & { score: number }> {
  const q = [...new Set(words(query))];
  if (!q.length || !passages.length) return [];
  const lengths = passages.map((p) => p.wordCount ?? words(p.text).length);
  const avg = lengths.reduce((n, l) => n + l, 0) / lengths.length || 1;
  const counts = passages.map((p) => termCounts(p.text.toLowerCase(), q));
  const df = q.map((_, t) => counts.reduce((n, c) => n + (c[t] ? 1 : 0), 0));
  const N = passages.length;
  const k1 = 1.4;
  const b = 0.75;
  const scored = passages.map((p, i) => {
    let score = 0;
    for (let t = 0; t < q.length; t++) {
      const n = df[t]!;
      const tf = counts[i]![t]!;
      if (!tf) continue;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * lengths[i]!) / avg));
    }
    // Passages that contain the words close together, or the whole phrase, first.
    if (q.length > 1 && p.text.toLowerCase().includes(query.toLowerCase().trim())) score *= 1.5;
    return { ...p, score };
  });
  return scored.filter((s) => s.score > 0).sort((a, c) => c.score - a.score).slice(0, k);
}

function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(p|div|h[1-6]|li|tr|br|section|article)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/** An embedding model for search by meaning. */
export interface Embedder {
  /** The model's id (vectors are made again when it changes). */
  id: string;
  /** Vectors for texts; `query` for a question, `doc` for a passage (some models word them differently). */
  embed(texts: string[], kind: "query" | "doc"): Promise<number[][]>;
}

function normalize(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

function dot(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i++) s += a[i]! * b[i]!;
  return s;
}

/**
 * Moves an old-format index (`<id>.json`, format 0 or 1) to format 2 with the streaming scanner, so even a
 * half-gigabyte old file is read a file entry at a time. The old files are removed once the new generation is in place.
 *
 * @param dir - The knowledge folder.
 * @param id - The base.
 * @returns The new manifest, or undefined when there is no old index.
 */
export async function migrateLegacyIndex(dir: string, id: string): Promise<Manifest | undefined> {
  const legacy = join(dir, `${id}.json`);
  if (!(await stat(legacy).then((s) => s.isFile(), () => false))) return undefined;
  const legacyVec = join(dir, `${id}.vec`);
  const w = await IndexWriter.create(dir, id, 1);
  const meta: Record<string, unknown> = {};
  let byPlace = false;
  try {
    for await (const item of legacyEntries(legacy)) {
      if (item.kind === "meta") {
        meta[item.key] = item.value;
        continue;
      }
      const { mtime, size, passages } = item.value;
      if (passages.some((p) => Array.isArray(p.vec))) {
        // Format 0: the vectors are in the JSON.
        await w.add(item.key, mtime, size, passages.map(({ vec, vi: _vi, ...p }) => (Array.isArray(vec) ? { ...p, vec: Float32Array.from(vec) } : p)));
      } else {
        // Format 1: the vectors stay where they are in `<id>.vec` (written in this same order), only renamed.
        byPlace = true;
        await w.addStored(item.key, mtime, size, passages.map(({ vec: _v, ...p }) => p));
      }
    }
    const dim = typeof meta.dim === "number" ? meta.dim : undefined;
    const keepVec = byPlace && !!dim && (await stat(legacyVec).then(() => true, () => false));
    const m = await w.commit(
      { ...(typeof meta.vecModel === "string" ? { vecModel: meta.vecModel } : {}), ...(typeof meta.indexedAt === "string" ? { indexedAt: meta.indexedAt } : {}), ...(typeof meta.error === "string" ? { error: meta.error } : {}) },
      keepVec ? { vecFrom: legacyVec, dim } : undefined,
    );
    await rm(legacy, { force: true });
    await rm(legacyVec, { force: true });
    return m;
  } catch (e) {
    await w.abort();
    throw e;
  }
}

/** Keeps the knowledge bases and their indexes (in memory only each base's small manifest; passages stay on disk). */
export class Knowledge {
  private bases: KnowledgeBase[] = [];
  private manifests = new Map<string, Manifest>();
  private indexing = new Map<string, Promise<void>>();
  private watchers = new Map<string, FSWatcher[]>();
  private dirty = new Map<string, NodeJS.Timeout>();
  private loaded?: Promise<void>;

  /** Pictures still waiting for a description (a later pass takes them). */
  private later = new Map<string, NodeJS.Timeout>();

  /**
   * @param dir - The knowledge folder in KesherAI's data.
   * @param embedder - Search by meaning, when a model for it is set.
   * @param seeing - Describes a picture with a vision model on this computer, when one is loaded (never a cloud model:
   *   the user's pictures stay here), and whether a chat is working now (pictures then wait, so chats stay fast).
   * @param options - `reindexOnLoad: false` keeps the indexes as they are on disk after loading (tests of the format);
   *   `checkpointVectors` sets how many new vectors come between two checkpoints of a reindex (tests; default
   *   {@link CHECKPOINT_VECTORS}). `reindexOnLoad: "first-search"` waits for the first search instead (the app: an
   *   index brought up to date at start embeds new passages, and no model may load before it is used, Roee 18.12).
   *   `kesherd` says whether kesherd searches by words (docs/KESHERD.md); it must be the data folder's `knowledge`.
   */
  constructor(
    private readonly dir: string,
    private readonly embedder: () => Embedder | undefined = () => undefined,
    private readonly seeing: { describe?: () => Promise<((data: Buffer, mime: string) => Promise<string>) | undefined>; busy?: () => boolean } = {},
    private readonly options: { reindexOnLoad?: boolean | "first-search"; checkpointVectors?: number; kesherd?: () => KesherdPortOptions | undefined; homeNet?: HomeNet } = {},
  ) {}

  /** Web pages are read through it: home-network addresses only when the owner allowed them. */
  private get homeNet(): HomeNet {
    return (this.guard ??= this.options.homeNet ?? new HomeNet());
  }
  private guard?: HomeNet;

  /** The bases still to bring up to date after a start that waited for the first search. */
  private reindexLater = false;

  /** Brings every base up to date, one at a time, so the work (and the memory of one file's passages) never piles up. */
  private reindexEach(): void {
    void (async () => {
      for (const b of this.bases) await this.reindex(b.id).catch(() => undefined);
    })();
  }

  /** Reads the bases and starts keeping them up to date (once). */
  load(): Promise<void> {
    this.loaded ??= (async () => {
      try {
        this.bases = JSON.parse(await readFile(join(this.dir, "bases.json"), "utf8")) as KnowledgeBase[];
      } catch {
        this.bases = [];
      }
      for (const b of this.bases) {
        try {
          // Only the manifest is read; an index in an old format is moved to the new one first (once).
          const m = (await readManifest(this.dir, b.id)) ?? (await migrateLegacyIndex(this.dir, b.id));
          this.manifests.set(b.id, m ?? emptyManifest());
          if (m) await removeOtherGenerations(this.dir, b.id, m.gen);
        } catch {
          this.manifests.set(b.id, emptyManifest());
        }
        this.watch(b);
      }
      if (this.options.reindexOnLoad === "first-search") this.reindexLater = this.bases.length > 0;
      else if (this.options.reindexOnLoad !== false) this.reindexEach();
    })();
    return this.loaded;
  }

  private async saveBases() {
    await mkdir(this.dir, { recursive: true });
    await writeFile(join(this.dir, "bases.json"), JSON.stringify(this.bases, null, 2));
  }

  /** @returns The size on disk of a base's index (manifest, passages and vectors; a missing file counts as 0). */
  async baseSize(id: string): Promise<number> {
    return indexBytes(this.dir, id, this.manifests.get(id)?.gen);
  }

  /** @returns The bases with their status. */
  async list() {
    await this.load();
    return Promise.all(this.bases.map(async (b) => {
      const m = this.manifests.get(b.id) ?? emptyManifest();
      let passages = 0;
      let vectors = 0;
      for (const f of m.files.values()) {
        passages += f.n;
        vectors += f.nvec;
      }
      const e = this.embedder();
      const embedded = e && m.vecModel === e.id ? vectors : 0;
      return { ...b, files: m.files.size, passages, embedded, indexing: this.indexing.has(b.id), indexedAt: m.indexedAt ?? null, error: m.error ?? null, size: await this.baseSize(b.id) };
    }));
  }

  /**
   * Creates or changes a base, then indexes it.
   *
   * @param input - Name, folders, web pages.
   * @returns The base.
   */
  async save(input: Partial<KnowledgeBase> & { name: string }): Promise<KnowledgeBase> {
    await this.load();
    const old = input.id ? this.bases.find((b) => b.id === input.id) : undefined;
    const base: KnowledgeBase = {
      id: old?.id ?? randomUUID(),
      name: input.name.trim().slice(0, 80) || "Knowledge",
      ...(input.description?.trim() ? { description: input.description.trim().slice(0, 300) } : {}),
      folders: [...new Set((input.folders ?? old?.folders ?? []).map((f) => f.trim()).filter(Boolean))],
      urls: [...new Set((input.urls ?? old?.urls ?? []).map((u) => u.trim()).filter((u) => /^https?:\/\//.test(u)))],
      createdAt: old?.createdAt ?? new Date().toISOString(),
    };
    this.bases = old ? this.bases.map((b) => (b.id === base.id ? base : b)) : [...this.bases, base];
    if (!this.manifests.has(base.id)) this.manifests.set(base.id, emptyManifest());
    await this.saveBases();
    this.watch(base);
    void this.reindex(base.id).catch(() => undefined);
    return base;
  }

  /** Deletes a base and its index (never the documents). */
  async remove(id: string): Promise<void> {
    await this.load();
    // Only a base's own id: the files are found by name, so "bases" would match bases.json.
    if (!this.bases.some((b) => b.id === id)) return;
    this.unwatch(id);
    this.bases = this.bases.filter((b) => b.id !== id);
    this.manifests.delete(id);
    await this.saveBases();
    await removeOtherGenerations(this.dir, id, 0, true);
  }

  private unwatch(id: string) {
    for (const w of this.watchers.get(id) ?? []) w.close();
    this.watchers.delete(id);
  }

  /** Re-reads changed files soon after something in the folders changes. */
  private watch(b: KnowledgeBase) {
    this.unwatch(b.id);
    const list: FSWatcher[] = [];
    for (const f of b.folders) {
      try {
        const w = watch(f, { recursive: true, persistent: false }, () => {
          clearTimeout(this.dirty.get(b.id));
          const t = setTimeout(() => void this.reindex(b.id).catch(() => undefined), 5000);
          t.unref?.();
          this.dirty.set(b.id, t);
        });
        w.on("error", () => undefined);
        list.push(w);
      } catch {
        /* recursive watching is not available here: the index refreshes when searched */
      }
    }
    this.watchers.set(b.id, list);
  }

  /**
   * Whether a base's index must be written again: a file is new, changed or gone, a web page is due, a picture can be
   * described now, or passages need vectors. Only the folders are listed and the files' times read.
   *
   * @param b - The base.
   * @param m - Its manifest.
   * @param sameModel - Its vectors come from the active embedding model (or there is none).
   */
  private async needsWrite(b: KnowledgeBase, m: Manifest, sameModel: boolean): Promise<boolean> {
    if (m.error || !sameModel) return true;
    if (this.embedder() && [...m.files.values()].some((f) => f.nvec < f.n)) return true;
    let found = 0;
    const seen = new Set<string>();
    for (const folder of b.folders) {
      for await (const file of walk(folder)) {
        if (seen.has(file)) continue;
        seen.add(file);
        if (seen.size % 200 === 0) await new Promise<void>((done) => setImmediate(done));
        const old = m.files.get(file);
        if (old) found++;
        const st = await stat(file).catch(() => undefined);
        if (!st || st.size > MAX_FILE || (old && old.mtime === st.mtimeMs && old.size === st.size)) continue;
        // A picture that cannot be described now changes nothing yet.
        if (PIC_EXT[extname(file).toLowerCase()] && (st.size > MAX_PICTURE || this.seeing.busy?.() || !this.seeing.describe)) continue;
        return true;
      }
    }
    for (const url of b.urls) {
      if (seen.has(url)) continue;
      seen.add(url);
      const old = m.files.get(url);
      if (!old || Date.now() - old.mtime >= 24 * 3600_000) return true;
      found++;
    }
    // A file or page that is gone.
    return found !== m.files.size;
  }

  /**
   * Brings a base's index up to date: new and changed files are read, deleted ones dropped, web pages fetched again.
   * It writes a new generation file by file (unchanged files are copied from the current one), so memory holds one
   * file's passages and one batch of vectors at a time, whatever the base's size.
   *
   * @param id - The base.
   */
  reindex(id: string): Promise<void> {
    const running = this.indexing.get(id);
    if (running) return running;
    const p = (async () => {
      const b = this.bases.find((x) => x.id === id);
      if (!b) return;
      const m = this.manifests.get(id) ?? emptyManifest();
      const e = this.embedder();
      // Vectors of another model mean nothing next to this one's: all made again.
      const sameModel = !e || m.vecModel === e.id;
      // Nothing changed (the usual case after a folder event): no new generation, no rewrite of a big base.
      if (m.gen && !(await this.needsWrite(b, m, sameModel))) {
        this.manifests.set(id, { ...m, indexedAt: new Date().toISOString() });
        return;
      }
      await mkdir(this.dir, { recursive: true });
      // A run that stopped (crash, embedding error) goes on from its last checkpoint instead of starting over.
      const w = (await IndexWriter.resume(this.dir, id, m.gen + 1, e?.id)) ?? (await IndexWriter.create(this.dir, id, m.gen + 1));
      /** Written by the stopped run with these times: nothing to do again. */
      const resumed = (key: string, mtime?: number, size?: number) => {
        const done = w.files.get(key);
        return !!done && (mtime === undefined || (done.mtime === mtime && done.size === size));
      };
      const oldVec = m.dim && sameModel ? await open(vecPath(this.dir, id, m.gen), "r").catch(() => undefined) : undefined;
      const seen = new Set<string>();
      let describe: ((data: Buffer, mime: string) => Promise<string>) | null | undefined;
      let described = 0;
      let pending = 0;
      // Files wait here until enough passages need vectors for full batches of 16.
      const queue: Array<{ key: string; mtime: number; size: number; passages: PassageIn[] }> = [];
      let missing = 0;
      const flush = async () => {
        if (e) {
          const todo = queue.flatMap((f) => f.passages.filter((x) => !x.vec));
          for (let i = 0; i < todo.length; i += 16) {
            const batch = todo.slice(i, i + 16);
            const vecs = await e.embed(batch.map((x) => x.text), "doc");
            batch.forEach((x, j) => (x.vec = Float32Array.from(normalize(vecs[j] ?? []))));
          }
        }
        for (const f of queue) await w.add(f.key, f.mtime, f.size, f.passages);
        queue.length = 0;
        missing = 0;
        if (e && w.sinceCheckpoint >= (this.options.checkpointVectors ?? CHECKPOINT_VECTORS)) await w.checkpoint(e.id);
      };
      const put = async (key: string, mtime: number, size: number, passages: PassageIn[]) => {
        queue.push({ key, mtime, size, passages });
        if (e) missing += passages.filter((x) => !x.vec).length;
        if (missing >= 64 || queue.length >= 64) await flush();
      };
      /** Copies a file's entry from the current generation (with its vectors, when they are still good). */
      const keep = async (key: string) => {
        const ent = m.files.get(key);
        if (!ent) return;
        const stored = await readRecord(this.dir, id, m.gen, ent).catch(() => undefined);
        if (!stored) return;
        const places = stored.flatMap((x) => (typeof x.vi === "number" ? [x.vi] : []));
        const from = places.length ? Math.min(...places) : 0;
        const vecs = oldVec && places.length && m.dim ? await readVectors(oldVec, m.dim, from, Math.max(...places)).catch(() => undefined) : undefined;
        const dim = m.dim ?? 0;
        await put(key, ent.mtime, ent.size, stored.map(({ vi, ...x }) => (vecs && typeof vi === "number" ? { ...x, vec: vecs.subarray((vi - from) * dim, (vi - from + 1) * dim) } : x)));
      };
      try {
        for (const folder of b.folders) {
          for await (const file of walk(folder)) {
            if (seen.has(file)) continue;
            seen.add(file);
            // A turn for the event loop now and then: a folder of thousands of files never holds up the app.
            if (seen.size % 50 === 0) await new Promise<void>((done) => setImmediate(done));
            const st = await stat(file).catch(() => undefined);
            if (st && resumed(file, st.mtimeMs, st.size)) continue;
            const old = m.files.get(file);
            if (!st || st.size > MAX_FILE || (old && old.mtime === st.mtimeMs && old.size === st.size)) {
              await keep(file);
              continue;
            }
            const mime = PIC_EXT[extname(file).toLowerCase()];
            if (mime) {
              // A picture: described once by the local vision model, then searched like text. Without one, or while a
              // chat works, or past this pass's share, it waits (its old entry, if any, stays; a later pass takes it).
              if (st.size > MAX_PICTURE) {
                await keep(file);
                continue;
              }
              if (described >= PICTURES_PER_PASS || this.seeing.busy?.()) {
                pending++;
                await keep(file);
                continue;
              }
              describe ??= (await this.seeing.describe?.().catch(() => undefined)) ?? null;
              let text = "";
              try {
                text = describe ? (await describe(await readFile(file), mime)).trim() : "";
                if (describe) described++;
              } catch {
                pending++;
              }
              const rel = relative(folder, file) || file;
              if (text) await put(file, st.mtimeMs, st.size, passagesOf(`Picture ${rel}: ${text}`).map((t) => ({ source: rel, page: 1, text: t })));
              else await keep(file);
              continue;
            }
            let passages: PassageIn[] = [];
            try {
              const doc = await documentText(await readFile(file), file);
              const rel = relative(folder, file) || file;
              passages = doc.pages.flatMap((page, i) => passagesOf(extname(file) === ".html" || extname(file) === ".htm" ? htmlToText(page) : page).map((text) => ({ source: rel, page: i + 1, text })));
            } catch {
              /* unreadable: recorded with no passages, so it is not read again until it changes */
            }
            await put(file, st.mtimeMs, st.size, passages);
          }
        }
        for (const url of b.urls) {
          if (seen.has(url)) continue;
          seen.add(url);
          if (resumed(url)) continue;
          const old = m.files.get(url);
          let fresh: PassageIn[] | undefined;
          if (!old || Date.now() - old.mtime >= 24 * 3600_000) {
            // web pages: once a day
            try {
              const res = await this.homeNet.fetch(url, { headers: { "user-agent": "KesherAI" }, signal: AbortSignal.timeout(20_000) });
              if (res.ok) {
                const type = res.headers.get("content-type") ?? "";
                const text = /pdf/.test(type) ? (await documentText(new Uint8Array(await res.arrayBuffer()), "page.pdf")).pages.join("\n\n") : htmlToText(await res.text());
                fresh = passagesOf(text).map((t, i) => ({ source: url, page: i + 1, text: t }));
                await put(url, Date.now(), text.length, fresh);
              }
            } catch {
              /* offline: keep the old copy */
            }
          }
          if (!fresh) await keep(url);
        }
        await flush();
      } catch (err) {
        await oldVec?.close().catch(() => undefined);
        // With a checkpoint, the work up to it is kept for the next pass to resume; without one, nothing is worth keeping.
        if (w.checkpointed) await w.suspend();
        else await w.abort();
        // The base keeps its current index, with the error to show.
        const failed = { ...m, error: (err as Error).message };
        this.manifests.set(id, failed);
        if (m.gen) await writeManifest(this.dir, id, failed).catch(() => undefined);
        return;
      }
      await oldVec?.close().catch(() => undefined);
      const next = await w.commit({ ...((e?.id ?? m.vecModel) ? { vecModel: e?.id ?? m.vecModel } : {}), indexedAt: new Date().toISOString() });
      // Removed while it was indexing: nothing of it stays.
      if (!this.bases.some((x) => x.id === id)) {
        await removeOtherGenerations(this.dir, id, 0, true);
        return;
      }
      this.manifests.set(id, next);
      await removeOtherGenerations(this.dir, id, next.gen);
      // Pictures left for later: another pass in ten minutes.
      clearTimeout(this.later.get(id));
      if (pending) {
        const t = setTimeout(() => void this.reindex(id).catch(() => undefined), 10 * 60_000);
        t.unref?.();
        this.later.set(id, t);
      }
    })().finally(() => this.indexing.delete(id));
    this.indexing.set(id, p);
    return p;
  }

  /**
   * Searches one base, or all of them: by words (BM25) and, with an embedding model, by meaning, joined by rank
   * (reciprocal rank fusion). The passages and vectors are streamed from disk, so a search's memory is the matches'
   * small records and the best few passages, not the base.
   *
   * @param query - The question or words.
   * @param baseName - A base's name or id, or empty for all.
   * @param k - How many passages.
   * @returns The best passages, with source and page.
   */
  async search(query: string, baseName?: string, k = 8): Promise<KnowledgeHit[]> {
    await this.load();
    // The first search after a start: the bases catch up in the background (this search uses the indexes on disk).
    if (this.reindexLater) {
      this.reindexLater = false;
      this.reindexEach();
    }
    const pick = baseName?.trim().toLowerCase();
    const bases = (pick ? this.bases.filter((b) => b.id === pick || b.name.toLowerCase() === pick || b.name.toLowerCase().includes(pick)) : this.bases)
      .map((b) => ({ b, m: this.manifests.get(b.id) ?? emptyManifest() }));
    const want = Math.max(k * 4, 30);
    const q = [...new Set(words(query))];
    const e = this.embedder();

    // By meaning: only vectors from the active model (a base still being indexed again after the model changed keeps the
    // old model's vectors, which mean nothing next to the new model's question).
    const withVec = e ? bases.map((x, bi) => ({ ...x, bi })).filter(({ m }) => m.dim && m.vecModel === e.id && [...m.files.values()].some((f) => f.nvec)) : [];
    let qv: number[] | undefined;
    if (e && withVec.length) {
      try {
        qv = normalize((await e.embed([query], "query"))[0] ?? []);
      } catch {
        qv = undefined;
      }
    }
    let near: Array<{ bi: number; vi: number; s: number }> = [];
    if (qv) {
      for (const { b, m, bi } of withVec) {
        if (m.dim !== qv.length) continue;
        for await (const { start, data } of vectorChunks(vecPath(this.dir, b.id, m.gen), m.dim)) {
          for (let j = 0; j * m.dim < data.length; j++) near.push({ bi, vi: start + j, s: dot(qv, data.subarray(j * m.dim, (j + 1) * m.dim)) });
          if (near.length > want * 4) near = near.sort((x, y) => y.s - x.s).slice(0, want);
        }
      }
      near = near.sort((x, y) => y.s - x.s).slice(0, want);
    }
    if (!q.length && !qv) return [];
    if (!qv && bases.length) {
      const hits = await this.askKesherd(query, bases, k);
      if (hits) return hits;
    }

    // By words: one pass over the passages for BM25's counts; only the matches' numbers are kept.
    const placeOf = new Map(near.map((n, i) => [`${n.bi}:${n.vi}`, i]));
    const nearHit: Array<{ bi: number; key: string; pi: number; p: StoredPassage } | undefined> = [];
    const cands: Array<{ bi: number; key: string; pi: number; len: number; tf: number[]; phrase: boolean }> = [];
    const df = q.map(() => 0);
    let N = 0;
    let total = 0;
    const phrase = query.toLowerCase().trim();
    for (const [bi, { b, m }] of bases.entries()) {
      for await (const { key, passages } of records(this.dir, b.id, m)) {
        passages.forEach((p, pi) => {
          if (typeof p.vi === "number") {
            const at = placeOf.get(`${bi}:${p.vi}`);
            if (at !== undefined) nearHit[at] = { bi, key, pi, p };
          }
          if (!q.length) return;
          const d = words(p.text);
          N++;
          total += d.length;
          const tf = q.map(() => 0);
          let any = false;
          for (const w of d) {
            const at = q.indexOf(w);
            if (at >= 0) {
              tf[at]!++;
              any = true;
            }
          }
          if (!any) return;
          tf.forEach((n, i) => n && df[i]!++);
          cands.push({ bi, key, pi, len: d.length, tf, phrase: q.length > 1 && p.text.toLowerCase().includes(phrase) });
        });
      }
    }
    const avg = total / N || 1;
    const k1 = 1.4;
    const bm = 0.75;
    const byWords = cands
      .map((c) => {
        let score = 0;
        q.forEach((_, i) => {
          const n = df[i]!;
          const tf = c.tf[i]!;
          if (!n || !tf) return;
          const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
          score += (idf * tf * (k1 + 1)) / (tf + k1 * (1 - bm + (bm * c.len) / avg));
        });
        // Passages that contain the whole phrase first.
        if (c.phrase) score *= 1.5;
        return { ...c, score };
      })
      .filter((c) => c.score > 0)
      .sort((x, y) => y.score - x.score)
      .slice(0, want);

    // The winners' text, read back from their files' lines.
    const lines = new Map<string, StoredPassage[] | undefined>();
    const passage = async (bi: number, key: string, pi: number): Promise<StoredPassage | undefined> => {
      const id = `${bi}\0${key}`;
      if (!lines.has(id)) {
        const { b, m } = bases[bi]!;
        const ent = m.files.get(key);
        lines.set(id, ent ? await readRecord(this.dir, b.id, m.gen, ent).catch(() => undefined) : undefined);
      }
      return lines.get(id)?.[pi];
    };
    const hit = (bi: number, p: StoredPassage, score: number): KnowledgeHit => ({ base: bases[bi]!.b.name, source: p.source, page: p.page, text: p.text, score });

    if (!qv) {
      const out: KnowledgeHit[] = [];
      for (const c of byWords.slice(0, k)) {
        const p = await passage(c.bi, c.key, c.pi);
        if (p) out.push(hit(c.bi, p, Math.round(c.score * 100) / 100));
      }
      return out;
    }
    const fused = new Map<string, { bi: number; key: string; pi: number; p?: StoredPassage; s: number }>();
    const add = (bi: number, key: string, pi: number, rank: number, p?: StoredPassage) => {
      const id = `${bi}\0${key}\0${pi}`;
      const f = fused.get(id) ?? { bi, key, pi, s: 0 };
      f.s += 1 / (60 + rank);
      f.p ??= p;
      fused.set(id, f);
    };
    byWords.forEach((c, i) => add(c.bi, c.key, c.pi, i));
    nearHit.forEach((n, i) => n && add(n.bi, n.key, n.pi, i, n.p));
    const out: KnowledgeHit[] = [];
    for (const f of [...fused.values()].sort((x, y) => y.s - x.s).slice(0, k)) {
      const p = f.p ?? (await passage(f.bi, f.key, f.pi));
      if (p) out.push(hit(f.bi, p, Math.round(f.s * 10_000) / 100));
    }
    return out;
  }

  /** The search by words from kesherd; undefined when it is off or cannot answer for these indexes. */
  private async askKesherd(query: string, bases: Array<{ b: KnowledgeBase; m: Manifest }>, k: number): Promise<KnowledgeHit[] | undefined> {
    const options = this.options.kesherd?.();
    if (!options?.enabled || !Number.isInteger(k) || k < 1 || k > 50) return undefined;
    const body = { q: query.trim(), limit: k, bases: bases.map(({ b, m }) => ({ id: b.id, gen: m.gen, files: m.files.size })) };
    const text = await askKesherdRoute("/store/knowledge-search", dirname(this.dir), { timeoutMs: 11_000, ...options }, {}, { method: "POST", body });
    if (text === undefined) return undefined;
    try {
      const { hits } = JSON.parse(text) as { hits: Array<{ base: number; source: string; page: number; text: string; score: number }> };
      return hits.map((h) => ({ base: bases[h.base]!.b.name, source: h.source, page: h.page, text: h.text, score: Math.round(h.score * 100) / 100 }));
    } catch {
      return undefined;
    }
  }

  /** @returns The bases as loaded now (empty before `load()`). */
  current(): KnowledgeBase[] {
    return this.bases;
  }

  /** Indexes every base again (e.g. for new vectors after the embedding model changed). */
  async reindexAll(): Promise<void> {
    await this.load();
    for (const b of this.bases) await this.reindex(b.id).catch(() => undefined);
  }

  /** Stops watching folders. */
  close(): void {
    for (const id of [...this.watchers.keys()]) this.unwatch(id);
  }
}

async function* walk(dir: string, depth = 0): AsyncGenerator<string> {
  if (depth > 15) return;
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const e of entries) {
    if (e.name.startsWith(".")) continue;
    const full = join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) yield* walk(full, depth + 1);
    } else if (e.isFile() && (DOC_EXT.has(extname(e.name).toLowerCase()) || PIC_EXT[extname(e.name).toLowerCase()])) yield full;
  }
}

/**
 * The `search_knowledge` tool: the model searches the user's knowledge bases.
 *
 * @param k - The knowledge bases.
 * @returns The tool, or nothing when there are no bases yet.
 */
export function knowledgeTools(k: Knowledge): AgentTool[] {
  const bases = k.current();
  if (!bases.length) return [];
  return [
    {
      risk: "read",
      spec: {
        name: "search_knowledge",
        description: `Search the user's knowledge bases (their own documents and saved web pages) and answer from what you find. Always cite the source of each fact, like (handbook.pdf, p. 3). Search again with other words if the first results miss. Bases: ${bases.map((b) => `"${b.name}"${b.description ? ` (${b.description})` : ""}`).join(", ")}.`,
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Words to look for (in the documents' language)." },
            base: { type: "string", description: "Only this base (its name). Leave out to search all." },
          },
          required: ["query"],
        },
      },
      async run(input) {
        const hits = await k.search(String(input.query ?? ""), typeof input.base === "string" ? input.base : undefined);
        if (!hits.length) return { output: `Nothing found for "${String(input.query)}". Try other words or a synonym.` };
        return { output: hits.map((h, i) => `[${i + 1}] ${h.source}${/^https?:/.test(h.source) ? "" : `, p. ${h.page}`} (${h.base})\n${h.text}`).join("\n\n") };
      },
    },
  ];
}
