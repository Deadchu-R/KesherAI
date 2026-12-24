/**
 * Documents (design DocEditor): KesherAI's own documents, kept as Markdown, edited by her in a block editor and by the
 * model through the "document" tool; every change tells the open pages; the last 20 versions are kept.
 */
import { EventEmitter } from "node:events";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { replaceFile, uniqueTmp } from "./replace-file.js";
import { keepVersion, versionNumber } from "./versions.js";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { OwnedFile } from "./owned-file.js";
import type { AgentTool } from "@kesher/agent";
import type { AssetStore } from "./assets.js";
import { exportDoc, parseDocFormat, type PdfRenderer } from "./doc-export.js";

const ID = /^[\w-]{1,80}$/;
const MAX = 2 * 1024 * 1024;

/** A document. */
export interface Doc {
  id: string;
  title: string;
  /** The text, as Markdown. */
  body: string;
  convId?: string;
  /** The Word file this document was brought in from ("save back" writes to it again). */
  source?: { path: string };
  rev: number;
  updatedAt: string;
  /** The current version's number ("v3"; older files have none). */
  ver?: number;
  versions?: Array<{ rev: number; at: string; ver?: number; title: string; body: string }>;
}

/**
 * The document as it was at one of its versions ("v3"), for an export of an older version.
 *
 * @param d - The document.
 * @param ver - The version number as shown in the panel ("v3" is 3).
 * @returns The document itself when `ver` is the current version, a copy with that version's title and text, or undefined when no such version is kept.
 */
export function docAtVersion(d: Doc, ver: number): Doc | undefined {
  if (ver === versionNumber(d)) return d;
  const v = d.versions?.find((x) => x.ver === ver);
  return v ? { ...d, title: v.title, body: v.body, ver } : undefined;
}

/** The documents. */
export class DocStore extends EventEmitter {
  private writes = Promise.resolve();
  private kesherd?: () => KesherdPortOptions | undefined;

  /** @param dir - Where the files are. */
  constructor(private readonly dir: string) {
    super();
    this.setMaxListeners(100);
  }

  /**
   * With `kesherd.enabled` on and kesherd running, kesherd writes the files (docs/KESHERD.md, "D2"); the rules stay here.
   *
   * @param kesherd - Whether and where kesherd runs, asked at each write. Only for the data folder's `docs`.
   */
  useKesherd(kesherd: () => KesherdPortOptions | undefined): void {
    this.kesherd = kesherd;
  }

  /** One document's file as a store kesherd can own. A damaged one is never written over. */
  private owned(id: string): OwnedFile {
    return new OwnedFile(this.file(id), `doc/${id}`, this.kesherd, dirname(this.dir), 0o600, true);
  }

  private file(id: string): string {
    if (!ID.test(id)) throw Object.assign(new Error("Bad document id."), { statusCode: 400 });
    return join(this.dir, `${id}.json`);
  }

  /** Every document, newest first (without the text). */
  async list(): Promise<Array<{ id: string; title: string; words: number; convId?: string; updatedAt: string }>> {
    const names = (await readdir(this.dir).catch(() => [] as string[])).filter((n) => n.endsWith(".json"));
    const docs = await Promise.all(names.map((n) => this.get(n.slice(0, -5)).catch(() => undefined)));
    return docs
      .filter((d): d is Doc => !!d)
      .map((d) => ({ id: d.id, title: d.title, words: d.body.split(/\s+/).filter(Boolean).length, ...(d.convId ? { convId: d.convId } : {}), updatedAt: d.updatedAt }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  /** One document, or undefined. */
  async get(id: string): Promise<Doc | undefined> {
    const text = await readFile(this.file(id), "utf8").catch(() => undefined);
    return text ? (JSON.parse(text) as Doc) : undefined;
  }

  /** A new document (a chat's own when convId is given; its existing one is returned). */
  async create(p: { title: string; body?: string; convId?: string; source?: { path: string } }): Promise<Doc> {
    const id = p.convId ? `chat-${p.convId}` : randomUUID();
    const had = p.convId ? await this.get(id) : undefined;
    if (had) return had;
    const d: Doc = { id, title: p.title.trim().slice(0, 160) || "Document", body: String(p.body ?? "").slice(0, MAX), ...(p.convId ? { convId: p.convId } : {}), ...(p.source ? { source: p.source } : {}), rev: 0, updatedAt: new Date().toISOString() };
    return this.owned(id).update<Doc>((text) => (text ? { result: JSON.parse(text) as Doc } : { text: JSON.stringify(d), result: d }));
  }

  /**
   * Changes a document under its lock (keeping the version before), saves it and tells the open pages.
   *
   * @param id - The document.
   * @param fn - Changes it in place; may throw to refuse.
   * @param force - A tool's edit or a restore: always its own version (typing makes one a minute).
   */
  async update(id: string, fn: (d: Doc) => void, force = false): Promise<Doc> {
    let out!: Doc;
    const run = this.writes.then(async () => {
      out = await this.owned(id).update<Doc>((text) => {
        if (!text) throw Object.assign(new Error("No such document."), { statusCode: 404 });
        const d = JSON.parse(text) as Doc;
        const before = { rev: d.rev, at: d.updatedAt, title: d.title, body: d.body };
        fn(d);
        if (d.body.length > MAX) throw Object.assign(new Error("This document is too long (2 MB)."), { statusCode: 413 });
        keepVersion(d, before, force);
        d.rev++;
        d.updatedAt = new Date().toISOString();
        return { text: JSON.stringify(d), result: d };
      });
    });
    this.writes = run.catch(() => undefined);
    await run;
    this.emit(`change:${id}`, out.rev);
    return out;
  }

  /** The open page's save, from the revision it started at (an older one is refused). */
  save(id: string, p: { title?: unknown; body?: unknown; rev: number }): Promise<Doc> {
    if (typeof p.body !== "string") throw Object.assign(new Error("body must be text."), { statusCode: 400 });
    const body = p.body;
    return this.update(id, (d) => {
      if (p.rev !== d.rev) throw Object.assign(new Error("The document changed; load it and save again."), { statusCode: 409 });
      d.body = body;
      if (typeof p.title === "string" && p.title.trim()) d.title = p.title.trim().slice(0, 160);
    });
  }

  /** Back to an earlier version. */
  restore(id: string, rev: number): Promise<Doc> {
    return this.update(id, (d) => {
      const v = d.versions?.find((x) => x.rev === rev);
      if (!v) throw Object.assign(new Error("No such version."), { statusCode: 404 });
      d.title = v.title;
      d.body = v.body;
    }, true);
  }

  /**
   * Brings in the older "Pages" documents (one JSON each, Markdown in `content`) once: each one not here yet becomes
   * a document with the same id, so its old #/pages link opens it. The old files stay where they are.
   *
   * @param pagesDir - The old pages folder.
   * @returns How many were brought in.
   */
  async importPages(pagesDir: string): Promise<number> {
    let n = 0;
    for (const name of (await readdir(pagesDir).catch(() => [] as string[])).filter((x) => x.endsWith(".json"))) {
      const id = name.slice(0, -5);
      if (!ID.test(id) || (await this.get(id).catch(() => undefined))) continue;
      type Old = { title?: unknown; content?: unknown; updatedAt?: unknown } | null;
      let p: Old;
      try {
        p = JSON.parse(await readFile(join(pagesDir, name), "utf8")) as Old;
      } catch {
        continue; // A broken or unreadable file is skipped, not the rest.
      }
      if (!p || typeof p.content !== "string") continue;
      await this.write({ id, title: String(p.title ?? "").trim().slice(0, 160) || "Document", body: p.content.slice(0, MAX), rev: 0, updatedAt: typeof p.updatedAt === "string" ? p.updatedAt : new Date().toISOString() });
      n++;
    }
    return n;
  }

  /** Deletes a document. */
  async remove(id: string): Promise<void> {
    await this.owned(id).remove();
    this.emit(`change:${id}`, -1);
  }

  private async write(d: Doc): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    const file = this.file(d.id);
    const tmp = uniqueTmp(file);
    await writeFile(tmp, JSON.stringify(d), { mode: 0o600 });
    await replaceFile(tmp, file);
  }
}

/**
 * A section of Markdown by its heading: from the heading line to the next heading of the same or a higher level.
 *
 * @param body - The document.
 * @param heading - The heading's text (without #).
 * @returns Where it starts and ends, or undefined.
 */
export function findSection(body: string, heading: string): { start: number; end: number } | undefined {
  const lines = body.split("\n");
  const want = heading.trim().replace(/^#+\s*/, "").toLowerCase();
  let at = -1;
  let level = 0;
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,6})\s+(.*)$/.exec(lines[i]!);
    if (!m) continue;
    if (at < 0 && m[2]!.trim().toLowerCase() === want) {
      at = i;
      level = m[1]!.length;
    } else if (at >= 0 && m[1]!.length <= level) {
      return { start: lines.slice(0, at).join("\n").length + (at ? 1 : 0), end: lines.slice(0, i).join("\n").length + 1 };
    }
  }
  return at < 0 ? undefined : { start: lines.slice(0, at).join("\n").length + (at ? 1 : 0), end: body.length };
}

const stores = new Map<string, DocStore>();

/** The one document store of a data folder (the routes and the chats' tool share it). */
export function docStoreFor(dir: string): DocStore {
  let s = stores.get(dir);
  if (!s) stores.set(dir, (s = new DocStore(dir)));
  return s;
}

/**
 * The chat's "document" tool: writes and edits the chat's own document, which the user sees and edits in KesherAI.
 *
 * @param store - The documents.
 * @param convId - The chat.
 * @param title - The chat's title.
 * @param files - Where "export" keeps the file it makes (the assets) and the PDF printer (the desktop app's); without
 *   the assets the action is not offered.
 */
export function docTools(store: DocStore, convId: string, title: () => string, files?: { assets: Pick<AssetStore, "save">; renderPdf?: PdfRenderer }): AgentTool[] {
  const id = `chat-${convId}`;
  const own = async (t?: string, other?: unknown) => {
    // A document opened in KesherAI (its "✨ ask" sends its id), or else this chat's own.
    if (typeof other === "string" && other && other !== id) {
      const d = await store.get(other).catch(() => undefined);
      if (!d) throw new Error(`No document "${other}".`);
      return d;
    }
    return (await store.get(id)) ?? store.create({ title: t || title() || "Document", convId });
  };
  return [
    {
      risk: "read",
      spec: {
        name: "document",
        description:
          "This chat's document, which the user sees and edits in KesherAI (no Word needed): use it when the user wants a document, summary, report, essay outline, letter or notes to keep. Markdown: # headings, lists, > quotes, tables, code. action 'read' returns it. action 'export' saves the document as a real file in format pdf, docx (Word) or md and returns its link: use it when the user wants a PDF or Word file, then give them that link exactly as returned; never say it is a PDF unless 'export' with format pdf succeeded. 'write' replaces it all (title, body). 'append' adds text at the end. 'section' replaces the section under a heading (heading: its text; body: the new section, including its heading line); a heading not found is added at the end. Write in the user's language, the language of this conversation, unless they ask for another: never ask which language to use. Read first when the user may have edited it. id: another document's id (when the user names one, as in #/docs/<id>); leave it out for this chat's own.",
        inputSchema: {
          type: "object",
          properties: {
            action: { type: "string", enum: ["read", "write", "append", "section", ...(files ? ["export"] : [])] },
            format: { type: "string", enum: ["pdf", "docx", "md"], description: "For action 'export'." },
            id: { type: "string" },
            title: { type: "string" },
            body: { type: "string" },
            heading: { type: "string" },
          },
          required: ["action"],
        },
      },
      async run(input) {
        const action = String(input.action ?? "read");
        const d = await own(typeof input.title === "string" ? input.title : undefined, input.id);
        if (action === "read") return { output: `# ${d.title}\n\n${d.body || "(empty)"}` };
        if (action === "export") {
          if (!files) throw new Error("Exporting is not available here.");
          const format = parseDocFormat(input.format);
          if (!format) throw new Error("Give the format: pdf, docx or md.");
          const made = await exportDoc(d, format, files.renderPdf);
          const asset = await files.assets.save(made.data, made.mimeType, { meta: { fileName: made.fileName, docId: d.id } });
          return { output: `Saved ${made.fileName} (${format === "docx" ? "Word" : format.toUpperCase()}, ${Math.max(1, Math.round(made.data.length / 1024))} KB): [${made.fileName}](/api/assets/${asset.id}). Give the user this link exactly as written.` };
        }
        const body = typeof input.body === "string" ? input.body.replace(/\r/g, "") : "";
        if (!body.trim()) throw new Error("Give the text (body).");
        const saved = await store.update(d.id, (x) => {
          if (action === "write") {
            x.body = body;
            if (typeof input.title === "string" && input.title.trim()) x.title = input.title.trim().slice(0, 160);
          } else if (action === "append") x.body = `${x.body.trimEnd()}${x.body.trim() ? "\n\n" : ""}${body}`;
          else if (action === "section") {
            const at = findSection(x.body, String(input.heading ?? ""));
            x.body = at ? `${x.body.slice(0, at.start)}${body.trimEnd()}\n\n${x.body.slice(at.end)}`.replace(/\n{3,}/g, "\n\n").trimEnd() : `${x.body.trimEnd()}\n\n${body}`;
          } else throw new Error(`Unknown action "${action}".`);
        }, true);
        return { output: `Saved v${versionNumber(saved)} (${saved.body.split(/\s+/).filter(Boolean).length} words). The user sees it at #/docs/${saved.id}. This saved the document in KesherAI only: it is not a PDF or Word file (use action 'export' for that).` };
      },
    },
  ];
}
