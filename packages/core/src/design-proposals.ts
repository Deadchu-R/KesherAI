/**
 * Screen designs from Gemini, on the PC (docs/GEMINI_MCP.md, "Designs").
 *
 * A design arrives through the hub's submit-only Gemini connector (`kesher_submit_design`, hub-client.ts `design`),
 * already checked and sanitized twice (design-submit.ts). Here it is saved under the data folder's `design-proposals/`
 * (one folder per page: `proposal.json`, `page.html`, and after rendering `desktop.png` / `phone.png`), rendered by
 * Playwright in a locked-down page (JavaScript off, every request aborted, offline, a CSP that loads nothing) at 1280
 * and 390 px, and listed on the research library's "עיצובים מ-Gemini" view (#/research/designs) for Accept / Reject /
 * Needs changes.
 *
 * An accepted design becomes a design-doc candidate: `design-proposals/candidates/` has the same layout as a design
 * render's output (`state.json`, `project/<Board>.dc.html`, `shots/`), so the lead merges it into the night's publish
 * with tools/design/night_merge.py `--render <that folder>`. Optionally an inbox task "build this screen" is added.
 * Once the publish is live, the lead marks those proposals published (`POST /api/design-proposals/published` with the
 * doc and version id; or "סמן כפורסם" on one card): they leave "waiting to publish" and their candidate boards are removed,
 * so the next night's merge does not carry them again.
 */
import { randomBytes, createHash } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { lockedPage, designIdOf, designKey, designKeyCounts, dupKeys, isApprovedState, resolveDuplicates, type DesignFolderRecord, type DesignProposalState, type DesignPublished, type DesignSubmission } from "@kesher/shared";
import { cleanLedger, ledgerView, newLedger, pendingPaths, pruneLedgers, type DriveLedger, type DriveView } from "./design-drive-ledger.js";
import { batchFolderName, uploadBatchToDrive, type DriveTarget, type DriveUpload, checkPublishDir, cleanPublishDir, defaultPublishDir, listIncoming, newBatchId, readIncoming, writeBatchIndex, writeBoardFolder, type BatchIndexItem, type IncomingBoard, type PublishDirCheck, type PublishResult } from "./design-publish.js";
import { BOARD_WIDTH, boardHtml } from "./design-canvas.js";
import { REVISION_PREFIX } from "./design-queue.js";
import { replaceFile } from "./replace-file.js";
import type { KesherdPortOptions } from "./kesherd-port.js";
import { OwnedFile } from "./owned-file.js";
import { cachedDesignThumb, type SharpThumbLoader } from "./design-thumbs.js";
import { findSystemBrowser, systemBrowserShooter } from "./system-browser.js";

/** Where a proposal stands. "changes" = Roee asked for changes (with a note). */
export type ProposalState = DesignProposalState;
/**
 * Where its pictures stand. "waiting" = in the render queue; "no-browser" = this PC has no browser to take them (no
 * Edge, Chrome or Chromium, and no Playwright; the interface says so and offers "Render again").
 */
export type RenderState = "waiting" | "done" | "failed" | "no-browser";

/** One proposal page (a design, or one variant of it). */
export interface DesignProposal {
  id: string;
  /** Pages sent in the same call share a group. */
  group: string;
  title: string;
  screen: string;
  kind: "new" | "change";
  notes: string;
  /** The variant's label, when the call had variants ("A" for the main page then). */
  variant?: string;
  receivedAt: string;
  state: ProposalState;
  /** Roee's note (needed for "changes"). */
  note?: string;
  decidedAt?: string;
  render: RenderState;
  renderError?: string;
  /** When the pictures were last rendered (the canvas puts it in their URL, so a cached picture lasts until a new render). */
  renderedAt?: string;
  /** Picture sizes in pixels, once rendered. */
  sizes?: { desktop?: { w: number; h: number }; phone?: { w: number; h: number } };
  /** The inbox task made on accept, if any. */
  task?: string;
  /** The design task it answers (`kesher_next_design`; design-queue.ts): a task or `rev-<proposal>` id. */
  taskId?: string;
  /** When and where it went into the design doc (state "published"). */
  published?: DesignPublished;
  /** When and where it was written to the publish folder (state "folder"). */
  folder?: DesignFolderRecord;
  /** An approved proposal of the same screen and task that this newer one would replace ("update of an approved design"). */
  updateOf?: string;
  /** State `superseded`: the newer proposal that took its place, and the state it had before. */
  supersededBy?: string;
  was?: ProposalState;
  /** Kept with "keep both" when a newer design of the same key was approved: never superseded by the duplicate rules. */
  keep?: boolean;
}

/** On accept, when an approved design of the same key already exists: replace it (supersede it) or keep both. */
export type ApprovedChoice = "replace" | "keep";

/** The publish-folder setting, and what was written from the Gemini intake (file name to its folder and time). */
interface PublishSettings {
  dir?: string;
  incoming: Record<string, DesignFolderRecord>;
  /** Also upload each batch to the user's Google Drive (needs the Google sign-in; off until the user turns it on). */
  drive?: boolean;
  /** The latest "Publish all to folder" run, for the status card and the tab (never the pages themselves). */
  lastBatch?: BatchSummary;
}

/** What the last batch did, kept in the settings file. */
export interface BatchSummary {
  batchId: string;
  at: string;
  /** The publish folder it wrote to. */
  dir: string;
  written: number;
  failed: Array<{ id: string; error: string }>;
}

/** The answer of "Publish all to folder". */
export interface BatchResult extends BatchSummary {
  /** The top-level index.json of the batch. */
  indexPath: string;
  /** The optional Google Drive upload of this batch (only when the setting is on and Google is connected). */
  drive?: DriveUpload;
  /** Each design written: its proposal id, folder and the files in it (`desktop.png` / `phone.png` only when they exist). */
  done: Array<{ id: string; folder: string; path: string; files: string[] }>;
}

/** An intake board with where it was last written, for the "From Gemini" list. */
export interface IncomingView extends IncomingBoard {
  folder?: DesignFolderRecord;
}

/** Where a publish went: the doc (artifact slug or name) and its version id; both optional. */
export interface PublishTarget {
  doc?: string;
  version?: string;
}

/** A doc name or version id as given by the caller: one line, no control characters, at most 120 characters. */
function cleanRef(v: unknown): string | undefined {
  if (typeof v !== "string") return undefined;
  // eslint-disable-next-line no-control-regex
  const t = v.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
  return t || undefined;
}

/** The two widths every design is rendered at. */
export const RENDER_WIDTHS = { desktop: 1280, phone: 390 } as const;
/** The design-doc area accepted designs go to (night_merge.py groups boards by it). */
export const CANDIDATE_GROUP = "עיצוב · Gemini";
const ID = /^d-\d{8}-[0-9a-f]{6}$/;
const SEEN_KEEP = 200;

/** Renders one locked-down page to a PNG at a width (injected in tests). */
export type ShotFn = (html: string, width: number) => Promise<Buffer>;

/** What the store needs from the app. */
export interface DesignProposalDeps {
  /** The data folder's `design-proposals/`. */
  dir: string;
  /** The renderer; undefined (or one that throws "no-browser") when this PC has no browser (system-browser.ts). */
  shoot?: ShotFn;
  /** Whether a browser is there now (checked before the waiting designs are rendered again; default: `shoot` is set). */
  canShoot?: () => boolean | Promise<boolean>;
  /** Adds an inbox task (accept with "also add a task"). */
  addTask?: (t: { title: string; goal: string; check?: string; kind?: string; source?: string; size?: string }) => Promise<{ id: string }>;
  /** A notification on the PC and the phone. */
  notify?: (title: string, body: string) => void;
  now?: () => number;
  /** The Gemini design intake's folders (`tools/design/incoming/`, `design-incoming/`). */
  incomingDirs?: () => Promise<readonly string[]>;
  /** The publish folder when the user has not picked one (default `~/.kesher/design-publish`). */
  defaultPublishDir?: string;
  /** The signed-in Google Drive, for "also upload to Google Drive" (google.ts; its existing `drive.file` upload). */
  drive?: DriveTarget;
  /** How the canvas thumbnails get `sharp` (tests pass a fake; design-thumbs.ts). */
  sharpThumb?: SharpThumbLoader;
  /** Resolves when no game runs (game-signal.ts `waitForNoGame`): renders and thumbnails wait during a game. */
  whenNoGame?: () => Promise<void>;
  /**
   * The design-out folder's BASE_VERSION file (tools/design/out/kesher/BASE_VERSION; written by Claude after each design-doc
   * publish). When its text changes, every accepted proposal is marked published (`syncPublished`). Undefined: no check.
   */
  baseVersionFile?: () => string | undefined;
  /** Whether and where kesherd runs, asked at each save of a `proposal.json` (docs/KESHERD.md, "D2"). */
  kesherd?: () => KesherdPortOptions | undefined;
}

/** A PNG's width and height (its IHDR). */
function pngSize(png: Buffer): { w: number; h: number } {
  return png.length > 24 ? { w: png.readUInt32BE(16), h: png.readUInt32BE(20) } : { w: 0, h: 0 };
}

async function writeAtomic(file: string, data: string | Buffer): Promise<void> {
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(tmp, data);
  await replaceFile(tmp, file);
}

/** The design-doc board name of a proposal (BOARD_NAME in design-render.ts accepts it). */
export function boardName(id: string, viewport: "desktop" | "phone"): string {
  return `Gemini-${id}${viewport === "phone" ? "Phone" : ""}.dc.html`;
}

/**
 * The store of Gemini design proposals: save, render, list, decide. One render at a time, in arrival order.
 */
export class DesignProposals {
  private queue: Promise<void> = Promise.resolve();
  /** Designs in the render queue, in order (the first one is being rendered), and each one's promise. */
  private queued = new Map<string, Promise<void>>();
  /** The design the render queue holds while a game runs (see {@link DesignProposals.heldByGame}). */
  private gameHeld?: string;
  /** The catch-up run of designs left "waiting" or "no-browser" (see `resumeRenders`), while it runs. */
  private resuming: Promise<number> | undefined;
  private resumeTimer: NodeJS.Timeout | undefined;
  /** Serializes every read-modify-write of a `proposal.json` (see `locked`). */
  private metaLock: Promise<unknown> = Promise.resolve();
  /**
   * Each proposal's `proposal.json` text as last read or written by this store (by id). Only this store writes those
   * files, so the list (polled every 20 s by the Designs canvas, 200+ designs) reads each file once per start instead
   * of on every poll. Text, not the parsed object: every reader gets its own copy, so no caller can change the cache.
   */
  private metaText = new Map<string, string>();
  private readonly now: () => number;

  /**
   * @param deps - The folder, the renderer, and the app's task inbox and notifications.
   */
  constructor(private readonly deps: DesignProposalDeps) {
    this.now = deps.now ?? Date.now;
  }

  private folder(id: string): string {
    if (!ID.test(id)) throw Object.assign(new Error("No such design."), { statusCode: 404 });
    return join(this.deps.dir, id);
  }

  /** The candidates folder (accepted designs, in a design render's layout) for night_merge.py. */
  get candidatesDir(): string {
    return join(this.deps.dir, "candidates");
  }

  /**
   * Saves a design that arrived from Gemini: one proposal per page (the main page and each variant), then queues their
   * render. A design already received (same title and page) is not saved again.
   *
   * @param d - The checked and sanitized submission.
   * @returns The new proposals' ids (empty for a repeat).
   */
  async add(d: DesignSubmission): Promise<string[]> {
    await mkdir(this.deps.dir, { recursive: true });
    const key = await designKey(d);
    const seenFile = join(this.deps.dir, "seen.json");
    const seen = await readFile(seenFile, "utf8").then((t) => JSON.parse(t) as unknown, () => []);
    const list = Array.isArray(seen) ? seen.filter((k): k is string => typeof k === "string") : [];
    if (list.includes(key)) return [];
    const t = this.now();
    // The task it answers: its `task_id`, else the id in its title (`KesherAI-D#<id> …`).
    const taskId = d.taskId ?? designIdOf(d.title);
    const day = new Date(t).toISOString().slice(0, 10).replace(/-/g, "");
    const group = `g-${day}-${randomBytes(3).toString("hex")}`;
    const pages = [{ label: d.variants?.length ? "A" : undefined, html: d.html, notes: d.notes }, ...(d.variants ?? []).map((v) => ({ label: v.label, html: v.html, notes: v.notes ?? d.notes }))];
    const ids: string[] = [];
    for (const p of pages) {
      const id = `d-${day}-${randomBytes(3).toString("hex")}`;
      const dir = join(this.deps.dir, id);
      await mkdir(dir, { recursive: true });
      const meta: DesignProposal = {
        id, group, title: d.title, screen: d.screen, kind: d.kind, notes: p.notes, ...(p.label ? { variant: p.label } : {}), ...(taskId ? { taskId } : {}),
        receivedAt: new Date(t).toISOString(), state: "new", render: "waiting",
      };
      await writeAtomic(join(dir, "page.html"), p.html);
      await this.writeMeta(meta);
      ids.push(id);
    }
    await writeAtomic(seenFile, JSON.stringify([...list, key].slice(-SEEN_KEEP)));
    // A redo of a design sent back with a note ("rev-<proposal>") puts the old one away: the new one waits for a decision.
    // The same screen for the same task again: the older ones are superseded, the new one is the one to decide on.
    await this.locked(async () => {
      const old = taskId?.startsWith(REVISION_PREFIX) ? await this.read(taskId.slice(REVISION_PREFIX.length)).catch(() => undefined) : undefined;
      if (old && old.state === "changes") await this.save({ ...old, state: "closed", decidedAt: new Date(t).toISOString() });
      await this.resolveDuplicatesNow();
    });
    for (const id of ids) void this.render(id);
    this.deps.notify?.("עיצוב חדש מ-Gemini · New Gemini design", `${d.title} (${ids.length})`);
    return ids;
  }

  /**
   * Renders a proposal's page at both widths (queued: one render at a time). The page is wrapped by `lockedPage`
   * (a CSP that loads nothing) and the renderer runs it with JavaScript off and the network blocked.
   *
   * @param id - The proposal.
   * @returns When done (never throws; the state says what happened).
   */
  render(id: string): Promise<void> {
    const already = this.queued.get(id);
    if (already) return already;
    const run = async () => {
      const dir = this.folder(id);
      const meta = await this.read(id);
      if (!meta) return;
      const html = lockedPage(await readFile(join(dir, "page.html"), "utf8"));
      if (!this.deps.shoot) {
        await this.patchRender(id, { render: "no-browser" });
        return;
      }
      // A browser and image encoding hold the processor: the whole queue waits while a game runs (and a few minutes after).
      // Meanwhile the canvas says "Paused for a game" on this design instead of "Rendering now…".
      if (this.deps.whenNoGame) {
        this.gameHeld = id;
        try {
          await this.deps.whenNoGame();
        } finally {
          this.gameHeld = undefined;
        }
      }
      try {
        const sizes: NonNullable<DesignProposal["sizes"]> = {};
        for (const vp of ["desktop", "phone"] as const) {
          const png = await this.deps.shoot(html, RENDER_WIDTHS[vp]);
          await writeAtomic(join(dir, `${vp}.png`), png);
          sizes[vp] = pngSize(png);
        }
        const fresh = await this.patchRender(id, { render: "done", sizes, renderedAt: new Date().toISOString() }, ["renderError"]);
        // The canvas's small pictures now, so it opens fast (best effort: it makes them on demand too).
        for (const vp of ["phone", "desktop"] as const) await this.thumb(id, vp).catch(() => undefined);
        // A design accepted before its pictures existed gets its boards now.
        if (fresh?.state === "accepted") await this.writeCandidate(fresh);
      } catch (e) {
        const msg = (e as Error).message ?? String(e);
        await this.patchRender(id, { render: msg === "no-browser" ? "no-browser" : "failed", ...(msg === "no-browser" ? {} : { renderError: msg.split("\n")[0]!.slice(0, 300) }) });
      }
    };
    const p = this.queue.then(run, run).catch(() => undefined).finally(() => this.queued.delete(id));
    this.queued.set(id, p);
    this.queue = p;
    return p;
  }

  /**
   * Whether the render queue waits for a game to close on this design (it is first in the queue).
   *
   * @param id - The proposal.
   * @returns True while its render is held by a game.
   */
  heldByGame(id: string): boolean {
    return this.gameHeld === id;
  }

  /**
   * How many designs are before this one in the render queue (0: it is being rendered now).
   *
   * @param id - The proposal.
   * @returns The count, or undefined when it is not in the queue.
   */
  queueAhead(id: string): number | undefined {
    let i = 0;
    for (const k of this.queued.keys()) {
      if (k === id) return i;
      i++;
    }
    return undefined;
  }

  /**
   * Renders again every design left "waiting" (a restart emptied the queue) or "no-browser" (it came before a browser
   * was found), one at a time: designs still awaiting a decision first, newest first. It works in rounds of at most
   * `roundMs` and rests `restMs` between them, so hundreds of pictures never hold the PC for long. When no browser is
   * there, the waiting ones are marked "no-browser" (the canvas says so instead of "Rendering…") and it looks again
   * after `retryMs`. Only one run at a time; a second call joins it.
   *
   * @param o - Round length, rest and retry times (ms; tests pass small ones).
   * @returns How many designs it rendered.
   */
  resumeRenders(o: { roundMs?: number; restMs?: number; retryMs?: number } = {}): Promise<number> {
    this.resuming ??= this.catchUp(o).finally(() => (this.resuming = undefined));
    return this.resuming;
  }

  /** Schedules `resumeRenders` after `ms` (app start: let the app settle first). The timer never keeps the app open. */
  scheduleResume(ms: number, o: { roundMs?: number; restMs?: number; retryMs?: number } = {}): void {
    clearTimeout(this.resumeTimer);
    this.resumeTimer = setTimeout(() => void this.resumeRenders(o), ms);
    this.resumeTimer.unref?.();
  }

  private async catchUp(o: { roundMs?: number; restMs?: number; retryMs?: number }): Promise<number> {
    const roundMs = o.roundMs ?? 10 * 60_000;
    const restMs = o.restMs ?? 2 * 60_000;
    const retryMs = o.retryMs ?? 30 * 60_000;
    const left = (await this.list())
      .filter((p) => (p.render === "waiting" || p.render === "no-browser") && !this.queued.has(p.id))
      .sort((a, b) => Number(b.state === "new") - Number(a.state === "new") || b.receivedAt.localeCompare(a.receivedAt));
    if (!left.length) return 0;
    const ready = this.deps.shoot ? await Promise.resolve(this.deps.canShoot ? this.deps.canShoot() : true).catch(() => false) : false;
    if (!ready) {
      for (const p of left) if (p.render === "waiting") await this.patchRender(p.id, { render: "no-browser" });
      this.scheduleResume(retryMs, o);
      return 0;
    }
    let done = 0;
    let started = this.now();
    for (const p of left) {
      if (this.now() - started > roundMs) {
        await new Promise((r) => setTimeout(r, restMs));
        started = this.now();
      }
      await this.render(p.id);
      const after = await this.read(p.id);
      // The browser went away in the middle: stop here and look again later.
      if (after?.render === "no-browser") {
        this.scheduleResume(retryMs, o);
        break;
      }
      if (after?.render === "done") done++;
    }
    return done;
  }

  /**
   * Runs one read-modify-write of proposal files after all earlier ones. A render finishing in the background must never
   * save a stale copy over a decision or a supersede that landed while it was working.
   */
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.metaLock.then(fn, fn);
    this.metaLock = run.catch(() => undefined);
    return run;
  }

  /**
   * Writes only the render fields onto the proposal as it is now (re-read under the lock), so state, notes and the
   * duplicate marks are never overwritten by a render that began earlier.
   *
   * @param id - The proposal.
   * @param patch - The render fields to set.
   * @param drop - Fields to remove.
   * @returns The saved proposal, or undefined when it is gone.
   */
  private patchRender(id: string, patch: Partial<DesignProposal>, drop: (keyof DesignProposal)[] = []): Promise<DesignProposal | undefined> {
    return this.locked(async () => {
      const cur = await this.read(id);
      if (!cur) return undefined;
      const next: DesignProposal = { ...cur, ...patch };
      for (const k of drop) delete next[k];
      await this.save(next);
      return next;
    });
  }

  /** Resolves when every queued render is done (tests, shutdown). */
  idle(): Promise<void> {
    return this.queue;
  }

  /** One proposal's meta, or undefined. */
  async read(id: string): Promise<DesignProposal | undefined> {
    let text = this.metaText.get(id);
    if (text === undefined) {
      text = await readFile(join(this.folder(id), "proposal.json"), "utf8").catch(() => "");
      if (text) this.metaText.set(id, text);
    }
    try {
      return text ? (JSON.parse(text) as DesignProposal) : undefined;
    } catch {
      return undefined;
    }
  }

  private async save(meta: DesignProposal): Promise<void> {
    await this.writeMeta(meta);
  }

  /** Writes a proposal's `proposal.json` and keeps its text for {@link DesignProposals.read} (dropped if the write fails). */
  private async writeMeta(meta: DesignProposal): Promise<void> {
    const text = JSON.stringify(meta, null, 1);
    this.metaText.delete(meta.id);
    const file = join(this.folder(meta.id), "proposal.json");
    const kesherd = this.deps.kesherd?.();
    if (kesherd?.enabled) {
      const owned = new OwnedFile(file, `design-proposal/${meta.id}`, () => kesherd, dirname(this.deps.dir), undefined, true);
      await owned.update(() => ({ text, result: undefined }));
    } else await writeAtomic(file, text);
    this.metaText.set(meta.id, text);
  }

  /**
   * Fills the text cache from kesherd before the first list, so the files are not read one by one here. Only while
   * nothing is cached, and never over a text this store has read or written meanwhile.
   *
   * @param ask - Sends the folder to kesherd; its JSON text, or undefined.
   */
  async prime(ask: (dir: string) => Promise<string | undefined>): Promise<void> {
    if (this.metaText.size) return;
    const text = await ask(this.deps.dir);
    if (text === undefined) return;
    for (const [id, saved] of Object.entries((JSON.parse(text) as { texts: Record<string, string> }).texts)) {
      if (saved && !this.metaText.has(id)) this.metaText.set(id, saved);
    }
  }

  /**
   * Every proposal, newest first.
   *
   * @returns The proposals' metas.
   */
  async list(): Promise<DesignProposal[]> {
    // The one-time pass over proposals saved before the duplicate rules (idempotent; once per start).
    this.migrated ??= this.resolveDuplicates().then(() => undefined, () => undefined);
    await this.migrated;
    return this.readAll();
  }

  private migrated?: Promise<void>;

  /** Every proposal as saved, newest first (no duplicate pass). */
  private async readAll(): Promise<DesignProposal[]> {
    const names = (await readdir(this.deps.dir).catch(() => [] as string[])).filter((n) => ID.test(n));
    // A folder removed from outside the app also leaves the cache.
    const present = new Set(names);
    for (const id of this.metaText.keys()) if (!present.has(id)) this.metaText.delete(id);
    const all = await Promise.all(names.map((n) => this.read(n)));
    return all.filter((p): p is DesignProposal => !!p).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt) || a.id.localeCompare(b.id));
  }

  /**
   * Applies the duplicate rules (shared `resolveDuplicates`): per screen and task, older arrivals become `superseded`
   * (kept, with `supersededBy` and the state they had in `was`; a superseded approved design leaves the design-doc
   * candidates), and a newer one that would replace an approved design is marked `updateOf` it. Idempotent.
   *
   * @returns The ids changed.
   */
  resolveDuplicates(): Promise<string[]> {
    return this.locked(() => this.resolveDuplicatesNow());
  }

  /** `resolveDuplicates` for a caller already holding the lock. */
  private async resolveDuplicatesNow(): Promise<string[]> {
    const all = await this.readAll();
    const byId = new Map(all.map((p) => [p.id, p] as const));
    const changed: string[] = [];
    for (const c of resolveDuplicates(all)) {
      const cur = byId.get(c.id);
      if (!cur) continue;
      const next: DesignProposal = { ...cur };
      if (c.supersede) {
        Object.assign(next, { state: "superseded", supersededBy: c.supersede.by, was: c.supersede.was });
        delete next.updateOf;
        if (c.supersede.was === "accepted") await this.removeCandidate(c.id);
      }
      if (c.updateOf === null) delete next.updateOf;
      else if (c.updateOf) next.updateOf = c.updateOf;
      byId.set(c.id, next);
      await this.save(next);
      changed.push(c.id);
    }
    return changed;
  }

  /**
   * A proposal's sanitized page (for the interface's sandboxed preview, already wrapped by `lockedPage`).
   *
   * @param id - The proposal.
   */
  async page(id: string): Promise<string | undefined> {
    const html = await readFile(join(this.folder(id), "page.html"), "utf8").catch(() => undefined);
    return html === undefined ? undefined : lockedPage(html);
  }

  /**
   * A proposal's picture.
   *
   * @param id - The proposal.
   * @param viewport - desktop or phone.
   */
  async shot(id: string, viewport: "desktop" | "phone"): Promise<Buffer | undefined> {
    return readFile(join(this.folder(id), `${viewport}.png`)).catch(() => undefined);
  }

  /**
   * A proposal's small picture for the canvas (design-thumbs.ts): WebP, the top of the picture in the frame's shape,
   * made once and kept beside the PNG.
   *
   * @param id - The proposal.
   * @param viewport - Which picture.
   * @returns The WebP, or undefined when there is no picture or no `sharp` (send the PNG then).
   */
  async thumb(id: string, viewport: "desktop" | "phone"): Promise<Buffer | undefined> {
    const dir = this.folder(id);
    return cachedDesignThumb(join(dir, `${viewport}.png`), join(dir, `${viewport}.thumb.webp`), viewport, this.deps.sharpThumb);
  }

  /**
   * Accept, reject or ask for changes. Accepting writes the design-doc candidate boards (and, with `task`, adds an inbox
   * task to build the screen); rejecting or asking for changes after an accept removes its boards again.
   *
   * @param id - The proposal.
   * @param state - The decision.
   * @param o - The note (needed for "changes") and whether to add a build task on accept.
   * @returns The updated proposal.
   * @throws With statusCode 400/404 for a bad decision or an unknown id.
   */
  decide(id: string, state: ProposalState, o: { note?: string; task?: boolean; approved?: ApprovedChoice } = {}): Promise<DesignProposal> {
    return this.locked(() => this.decideNow(id, state, o));
  }

  /** `decide` for a caller already holding the lock. */
  private async decideNow(id: string, state: ProposalState, o: { note?: string; task?: boolean; approved?: ApprovedChoice }): Promise<DesignProposal> {
    const meta = await this.read(id);
    if (!meta) throw Object.assign(new Error("No such design."), { statusCode: 404 });
    if (!["new", "accepted", "rejected", "changes", "closed"].includes(state)) throw Object.assign(new Error("state must be accepted, rejected, changes, closed or new (mark published with /published)."), { statusCode: 400 });
    if (meta.state === "superseded") throw Object.assign(new Error("This is an older version: decide on the newest one."), { statusCode: 409 });
    const note = String(o.note ?? "").replace(/\s+/g, " ").trim().slice(0, 1000);
    if (state === "changes" && !note) throw Object.assign(new Error("Write what to change."), { statusCode: 400 });
    // Never a silent double approval: an approved design of the same screen and task is replaced or kept, by choice.
    if (state === "accepted" && !isApprovedState(meta.state)) {
      const all = await this.readAll();
      const keys = dupKeys(all);
      const others = all.filter((p) => p.id !== id && keys.get(p.id) === keys.get(id) && isApprovedState(p.state));
      if (others.length && o.approved !== "replace" && o.approved !== "keep") {
        throw Object.assign(new Error("An approved design of this screen already exists: choose replace or keep both."), { statusCode: 409, code: "approved-exists", approved: others.map((p) => p.id) });
      }
      for (const p of others) {
        if (o.approved === "replace") {
          if (p.state === "accepted") await this.removeCandidate(p.id);
          const rest: DesignProposal = { ...p, state: "superseded", supersededBy: id, was: p.state };
          delete rest.keep;
          await this.save(rest);
        } else await this.save({ ...p, keep: true });
      }
    }
    let next: DesignProposal = { ...meta, state, decidedAt: new Date(this.now()).toISOString() };
    // A new decision on a published design (e.g. sent back for a redo) ends its published record.
    delete next.published;
    delete next.folder;
    if (note) next.note = note;
    else delete next.note;
    if (state === "accepted") {
      if (o.task && !meta.task && this.deps.addTask) {
        const dir = this.folder(id);
        const t = await this.deps.addTask({
          title: `Build screen: ${meta.screen}`.slice(0, 200),
          goal: [
            `Build the ${meta.kind === "change" ? "new look of the existing screen" : "new screen"} "${meta.screen}" from the accepted Gemini design "${meta.title}"${meta.variant ? ` (variant ${meta.variant})` : ""}.`,
            `The design: ${join(dir, "page.html")} (pictures: desktop.png, phone.png in the same folder).`,
            `Designer's notes: ${meta.notes || "-"}`,
            ...(note ? [`Roee's note: ${note}`] : []),
            "Use the existing components and the tokens in apps/web/src/styles.css (do not copy the design's CSS); Hebrew and English; 390 px phone; also in the chat (surfaces.ts); a design scenario for the screen.",
          ].join("\n"),
          check: "The screen looks like the accepted design at 1280 and 390 px, with its design board rendered.",
          kind: "code",
          source: "gemini-design",
          size: "M",
        });
        next = { ...next, task: t.id };
      }
      await this.writeCandidate(next);
    } else await this.removeCandidate(id);
    await this.save(next);
    // An accepted update no longer points at the design it replaced; a decided one is no longer an update.
    await this.resolveDuplicatesNow();
    return (await this.read(id)) ?? next;
  }

  /**
   * Marks an accepted proposal published: its boards went into the design doc. Records the time and, when given, the doc
   * and version id, and removes its candidate boards so the next night's merge does not carry them again. Idempotent:
   * a proposal already published is returned as it is (its first time, doc and version are kept).
   *
   * @param id - The proposal.
   * @param to - The doc and version it went into (each optional; cleaned to one short line).
   * @returns The published proposal.
   * @throws With statusCode 404 for an unknown id, 409 when the proposal is not accepted.
   */
  markPublished(id: string, to: PublishTarget = {}): Promise<DesignProposal> {
    return this.locked(() => this.markPublishedNow(id, to));
  }

  /** `markPublished` for a caller already holding the lock. */
  private async markPublishedNow(id: string, to: PublishTarget): Promise<DesignProposal> {
    const meta = await this.read(id);
    if (!meta) throw Object.assign(new Error("No such design."), { statusCode: 404 });
    if (meta.state === "published") return meta;
    if (meta.state !== "accepted" && meta.state !== "folder") throw Object.assign(new Error("Only an accepted design can be marked published."), { statusCode: 409 });
    const doc = cleanRef(to.doc);
    const version = cleanRef(to.version);
    const next: DesignProposal = { ...meta, state: "published", published: { at: new Date(this.now()).toISOString(), ...(doc ? { doc } : {}), ...(version ? { version } : {}) } };
    await this.removeCandidate(id);
    await this.save(next);
    return next;
  }

  private get settingsFile(): string {
    return join(this.deps.dir, "publish-settings.json");
  }

  private async readSettings(): Promise<PublishSettings> {
    try {
      const j = JSON.parse(await readFile(this.settingsFile, "utf8")) as Partial<PublishSettings>;
      return { ...(typeof j.dir === "string" ? { dir: j.dir } : {}), incoming: j.incoming && typeof j.incoming === "object" ? j.incoming : {}, ...(j.lastBatch && typeof j.lastBatch === "object" ? { lastBatch: j.lastBatch } : {}), ...(j.drive === true ? { drive: true } : {}) };
    } catch {
      return { incoming: {} };
    }
  }

  private async writeSettings(st: PublishSettings): Promise<void> {
    await mkdir(this.deps.dir, { recursive: true });
    await writeAtomic(this.settingsFile, JSON.stringify(st, null, 1));
  }

  /**
   * Where "Publish to folder" writes, and whether that is the default.
   *
   * @returns The folder and `isDefault`.
   */
  async publishDir(): Promise<{ dir: string; isDefault: boolean }> {
    const st = await this.readSettings();
    return st.dir ? { dir: st.dir, isDefault: false } : { dir: this.deps.defaultPublishDir ?? defaultPublishDir(), isDefault: true };
  }

  /**
   * Picks another publish folder (or, with an empty value, the default again).
   *
   * @param dir - An absolute path (or `~/...`); empty or undefined resets to the default.
   * @throws With statusCode 400 for a path that is not absolute or is a root.
   */
  async setPublishDir(dir: unknown): Promise<{ dir: string; isDefault: boolean }> {
    const st = await this.readSettings();
    if (typeof dir === "string" && dir.trim()) {
      const clean = cleanPublishDir(dir);
      // A folder that cannot be written to is refused now, not at the first publish (a Google Drive folder that is not synced yet, a read-only disk).
      const check = await checkPublishDir(clean, true);
      if (!check.writable) throw Object.assign(new Error(check.reason), { statusCode: 400 });
      st.dir = clean;
    } else delete st.dir;
    await this.writeSettings(st);
    return this.publishDir();
  }

  /**
   * The folder setting with what is known about it, without writing anything: the check, the last batch and how many
   * approved designs wait. One call for the tab, the phone and the chat card.
   */
  async publishStatus(): Promise<{ dir: string; isDefault: boolean; check: PublishDirCheck; approved: number; lastBatch?: BatchSummary; drive: { available: boolean; on: boolean }; lastDrive?: DriveView }> {
    const [where, st, all] = await Promise.all([this.publishDir(), this.readSettings(), this.list()]);
    return { ...where, check: await checkPublishDir(where.dir), approved: designKeyCounts(all).publish, ...(st.lastBatch ? { lastBatch: st.lastBatch } : {}), drive: { available: !!this.deps.drive?.connected, on: st.drive === true }, ...(await this.lastDrive(st)) };
  }

  private get ledgerFile(): string {
    return join(this.deps.dir, "design-drive-ledger.json");
  }

  /** The Drive records by batch id (checked field by field; a damaged file gives none). */
  private async readLedgers(): Promise<Record<string, DriveLedger>> {
    try {
      const j = JSON.parse(await readFile(this.ledgerFile, "utf8")) as Record<string, unknown>;
      const out: Record<string, DriveLedger> = {};
      for (const v of Object.values(j && typeof j === "object" ? j : {})) {
        const l = cleanLedger(v);
        if (l) out[l.batchId] = l;
      }
      return out;
    } catch {
      return {};
    }
  }

  private async saveLedger(l: DriveLedger): Promise<void> {
    const all = await this.readLedgers();
    all[l.batchId] = l;
    await mkdir(this.deps.dir, { recursive: true });
    await writeAtomic(this.ledgerFile, JSON.stringify(pruneLedgers(all), null, 1));
  }

  /** The last batch's Drive copy for the status (only when a Drive copy was tried for it). */
  private async lastDrive(st: PublishSettings): Promise<{ lastDrive?: DriveView }> {
    const id = st.lastBatch?.batchId;
    const l = id ? (await this.readLedgers())[id] : undefined;
    return l ? { lastDrive: ledgerView(l) } : {};
  }

  /**
   * Tries again the files of the last batch that are not in Google Drive yet (a failed file, a folder that was not made).
   * Files already there are skipped and never uploaded twice. It uses the same Google sign-in and `drive.file` scope as
   * the batch and stores no new secret.
   *
   * @returns What this run did and the whole batch's Drive state.
   * @throws With statusCode 409 when Google is not connected, there is no batch with a Drive copy or nothing is left to send.
   */
  async retryDrive(): Promise<{ run: DriveUpload; view: DriveView }> {
    if (!this.deps.drive?.connected) throw Object.assign(new Error("Sign in to Google first (Settings › Google)."), { statusCode: 409 });
    const st = await this.readSettings();
    const id = st.lastBatch?.batchId;
    const l = id ? (await this.readLedgers())[id] : undefined;
    if (!st.lastBatch || !l) throw Object.assign(new Error("The last batch has no Google Drive copy to finish."), { statusCode: 409 });
    if (!pendingPaths(l).length) throw Object.assign(new Error("Everything of the last batch is already in Google Drive."), { statusCode: 409 });
    const run = await uploadBatchToDrive(this.deps.drive, { id: l.batchId, dir: st.lastBatch.dir, folders: l.plan }, l);
    await this.saveLedger(l);
    return { run, view: ledgerView(l) };
  }

  /**
   * Turns "also upload each batch to my Google Drive" on or off. It only ever uses the Google sign-in the app already has
   * (`drive.file`); it stores nothing new.
   *
   * @param on - The switch.
   * @throws With statusCode 409 when turning it on while Google is not connected.
   */
  async setDriveUpload(on: unknown): Promise<{ available: boolean; on: boolean }> {
    if (typeof on !== "boolean") throw Object.assign(new Error("Give on: true or false."), { statusCode: 400 });
    if (on && !this.deps.drive?.connected) throw Object.assign(new Error("Sign in to Google first (Settings › Google)."), { statusCode: 409 });
    const st = await this.readSettings();
    if (on) st.drive = true;
    else delete st.drive;
    await this.writeSettings(st);
    return { available: !!this.deps.drive?.connected, on };
  }

  /**
   * Writes one approved design to the publish folder (board, screenshots that exist, meta.json) and marks it "published
   * to folder". A repeat refreshes the same folder. The design-doc candidate stays for the design-doc publish.
   *
   * @param id - The proposal; it must be approved (or already written to the folder).
   * @returns The updated proposal.
   * @throws With statusCode 404 for an unknown id or a design with no page, 409 when it is not approved.
   */
  async publishToFolder(id: string): Promise<DesignProposal> {
    return (await this.writeProposal(id, (await this.publishDir()).dir)).proposal;
  }

  /** Writes one approved proposal into `dir` (named by `batch` when given) and marks it "published to folder". */
  private writeProposal(id: string, dir: string, batch?: { id: string; name: string }): Promise<{ proposal: DesignProposal; res: PublishResult }> {
    return this.locked(() => this.writeProposalNow(id, dir, batch));
  }

  /** `writeProposal` for a caller already holding the lock (read, write the folder and save as one step). */
  private async writeProposalNow(id: string, dir: string, batch?: { id: string; name: string }): Promise<{ proposal: DesignProposal; res: PublishResult }> {
    const meta = await this.read(id);
    if (!meta) throw Object.assign(new Error("No such design."), { statusCode: 404 });
    if (meta.state !== "accepted" && meta.state !== "folder") throw Object.assign(new Error("Only an approved design can be published to the folder."), { statusCode: 409 });
    const html = await readFile(join(this.folder(id), "page.html"), "utf8").catch(() => undefined);
    if (html === undefined) throw Object.assign(new Error("This design has no page to write."), { statusCode: 404 });
    const res = await writeBoardFolder(dir, {
      id, title: meta.title, state: "accepted", html,
      shots: { "desktop.png": await this.shot(id, "desktop"), "phone.png": await this.shot(id, "phone") },
      ...(batch ? { name: batch.name, meta: { screen: meta.screen, kind: meta.kind, task: meta.taskId, variant: meta.variant, approvedAt: meta.decidedAt, batch: batch.id } } : {}),
    }, this.now);
    const next: DesignProposal = { ...meta, state: "folder", folder: { path: res.path, at: res.at } };
    await this.save(next);
    return { proposal: next, res };
  }

  /**
   * "Publish all to folder": one batch that writes every approved design waiting to be published, each in its own folder
   * `<screen>-<task id>[-variant-<n>]` (board.html, meta.json, and the screenshots that exist), then the top-level
   * index.json that lists the batch under a batch id. The folder is probed first, so an unwritable folder fails the whole
   * batch with the reason before anything is written; after that one failing design does not stop the others. Variants of
   * one task are separate designs and are all written, never merged and nothing is deleted.
   *
   * @returns The batch id, folder, what was written and what failed (with the reason); also kept for the status card.
   * @throws With statusCode 409 when no approved design waits or the folder cannot be written to.
   */
  async publishBatch(): Promise<BatchResult> {
    // One batch at a time: a second tap (or a phone and the PC together) gets the running batch's answer, not a second run.
    if (this.batchRun) return this.batchRun;
    this.batchRun = this.runBatch().finally(() => { this.batchRun = undefined; });
    return this.batchRun;
  }

  private batchRun?: Promise<BatchResult>;

  private async runBatch(): Promise<BatchResult> {
    const dir = (await this.publishDir()).dir;
    const check = await checkPublishDir(dir, true);
    if (!check.writable) throw Object.assign(new Error(check.reason), { statusCode: 409 });
    const waiting = (await this.list()).filter((p) => p.state === "accepted").sort((a, b) => a.receivedAt.localeCompare(b.receivedAt) || a.id.localeCompare(b.id));
    if (!waiting.length) throw Object.assign(new Error("No approved design is waiting."), { statusCode: 409 });
    const batchId = newBatchId(this.now());
    const done: BatchResult["done"] = [];
    const items: BatchIndexItem[] = [];
    const failed: BatchResult["failed"] = [];
    for (const p of waiting) {
      try {
        const name = batchFolderName({ screen: p.screen, task: p.taskId ?? p.id, variant: p.variant });
        const { res } = await this.writeProposal(p.id, dir, { id: batchId, name });
        done.push({ id: p.id, folder: res.name, path: res.path, files: res.files });
        items.push({ id: p.id, folder: res.name, title: p.title, screen: p.screen, kind: p.kind, ...(p.taskId ? { task: p.taskId } : {}), ...(p.variant ? { variant: p.variant } : {}), ...(p.decidedAt ? { approvedAt: p.decidedAt } : {}), files: res.files });
      } catch (e) {
        failed.push({ id: p.id, error: (e as Error).message });
      }
    }
    const at = new Date(this.now()).toISOString();
    const indexPath = await writeBatchIndex(dir, { batchId, at, items, failed });
    const summary: BatchSummary = { batchId, at, dir, written: done.length, failed };
    const st = await this.readSettings();
    st.lastBatch = summary;
    await this.writeSettings(st);
    // Optional second copy in the user's own Google Drive; its failure never undoes the local batch.
    let drive: DriveUpload | undefined;
    if (st.drive && this.deps.drive?.connected) {
      const folders = done.map((d) => ({ folder: d.folder, files: d.files }));
      const ledger = newLedger(batchId, at, folders);
      drive = await uploadBatchToDrive(this.deps.drive, { id: batchId, dir, folders }, ledger);
      await this.saveLedger(ledger).catch(() => undefined); // the record only helps a later retry
    }
    return { ...summary, indexPath, done, ...(drive ? { drive } : {}) };
  }

  /**
   * The boards the Gemini design intake saved, each with where it was last written to the publish folder.
   *
   * @returns Newest first.
   */
  async incoming(): Promise<IncomingView[]> {
    const [boards, st] = await Promise.all([listIncoming((await this.deps.incomingDirs?.()) ?? []), this.readSettings()]);
    return boards.map((b) => (st.incoming[b.file] ? { ...b, folder: st.incoming[b.file] } : b));
  }

  /**
   * Writes one intake board (by file name) to the publish folder, as `gemini-<name>`; the "From Gemini" list shows where.
   *
   * @param file - The file name from {@link incoming}.
   * @returns Where it went.
   * @throws With statusCode 404 for a file that is not in the intake folders.
   */
  async publishIncoming(file: string): Promise<PublishResult> {
    const board = (await this.incoming()).find((b) => b.file === file);
    const html = board ? await readIncoming((await this.deps.incomingDirs?.()) ?? [], file) : undefined;
    if (!board || html === undefined) throw Object.assign(new Error("No such board."), { statusCode: 404 });
    const res = await writeBoardFolder((await this.publishDir()).dir, { id: board.id, title: board.title, state: "from-gemini", html }, this.now);
    const st = await this.readSettings();
    st.incoming[file] = { path: res.path, at: res.at };
    await this.writeSettings(st);
    return res;
  }

  /**
   * The publish flow's step after a design-doc publish went live: marks published every accepted proposal whose boards
   * were in it (all accepted ones with rendered boards, or only `ids`). Proposals already published are left as they are.
   *
   * @param to - The doc and the version id the publish made.
   * @param ids - Only these proposals (unknown or not-accepted ids are skipped).
   * @returns The ids marked now.
   */
  async publishAccepted(to: PublishTarget, ids?: readonly string[]): Promise<string[]> {
    const want = ids ? new Set(ids) : undefined;
    const marked: string[] = [];
    for (const p of await this.list()) {
      if ((p.state !== "accepted" && p.state !== "folder") || (want ? !want.has(p.id) : p.render !== "done")) continue;
      await this.markPublished(p.id, to);
      marked.push(p.id);
    }
    return marked;
  }

  /**
   * "סמן הכול כפורסם / Mark all published": marks every accepted design (and every one written to the folder) published
   * now, rendered or not. Ones already published are left as they are.
   *
   * @param to - The doc and version, when known (optional).
   * @returns The ids marked now.
   */
  async markAllPublished(to: PublishTarget = {}): Promise<string[]> {
    const ids = (await this.list()).filter((p) => p.state === "accepted" || p.state === "folder").map((p) => p.id);
    return ids.length ? this.publishAccepted(to, ids) : [];
  }

  /** The BASE_VERSION text this store last acted on (kept beside the proposals; "" = none seen yet). */
  private get baseSeenFile(): string {
    return join(this.deps.dir, "published-base.txt");
  }

  /**
   * Checks the design-out folder's BASE_VERSION: when it differs from the one seen last, proposals were published into the
   * design doc, so every accepted one becomes published (with the date and that version). The first BASE_VERSION ever seen
   * is only remembered (nothing is known about what it held). Cheap when nothing changed: two small file reads.
   *
   * @returns The ids marked now (empty when BASE_VERSION did not change or there is none).
   */
  async syncPublished(): Promise<string[]> {
    const file = this.deps.baseVersionFile?.();
    if (!file) return [];
    const base = (await readFile(file, "utf8").catch(() => "")).trim();
    if (!base) return [];
    const seen = (await readFile(this.baseSeenFile, "utf8").catch(() => "")).trim();
    if (base === seen) return [];
    // Remember first, so a failure below (or a second poll at the same time) does not mark twice.
    await mkdir(this.deps.dir, { recursive: true });
    await writeAtomic(this.baseSeenFile, base);
    if (!seen) return [];
    return this.markAllPublished({ doc: "design doc", version: base });
  }

  /** The candidates folder's state.json (a design render's layout). */
  private async readState(): Promise<{ boards: Record<string, unknown>; pending: string[]; base: string }> {
    const text = await readFile(join(this.candidatesDir, "state.json"), "utf8").catch(() => "");
    try {
      const s = JSON.parse(text) as { boards?: Record<string, unknown>; pending?: string[] };
      return { boards: s.boards ?? {}, pending: Array.isArray(s.pending) ? s.pending : [], base: "" };
    } catch {
      return { boards: {}, pending: [], base: "" };
    }
  }

  /** Writes an accepted, rendered proposal's two boards into the candidates folder. */
  private async writeCandidate(meta: DesignProposal): Promise<void> {
    if (meta.render !== "done") return;
    const out = this.candidatesDir;
    await mkdir(join(out, "project"), { recursive: true });
    await mkdir(join(out, "shots"), { recursive: true });
    const state = await this.readState();
    const title = `Gemini: ${meta.title}${meta.variant && !meta.title.includes(meta.variant) ? ` (${meta.variant})` : ""}`.slice(0, 160);
    for (const vp of ["desktop", "phone"] as const) {
      const png = await this.shot(meta.id, vp);
      if (!png) continue;
      const size = pngSize(png);
      const name = boardName(meta.id, vp);
      const w = BOARD_WIDTH[vp];
      const h = Math.round((size.h * w) / Math.max(1, size.w));
      await writeAtomic(join(out, "shots", name.replace(/\.dc\.html$/, ".png")), png);
      await writeAtomic(join(out, "project", name), boardHtml(title, w, h, png.toString("base64"), "he"));
      state.boards[name] = { title, group: CANDIDATE_GROUP, viewport: vp, w, h, hash: createHash("sha256").update(png).digest("hex"), changedAt: new Date(this.now()).toISOString() };
      if (!state.pending.includes(name)) state.pending.push(name);
    }
    await writeAtomic(join(out, "state.json"), JSON.stringify(state, null, 1));
  }

  /** Removes a proposal's boards from the candidates folder. */
  private async removeCandidate(id: string): Promise<void> {
    const out = this.candidatesDir;
    const state = await this.readState();
    let changed = false;
    for (const vp of ["desktop", "phone"] as const) {
      const name = boardName(id, vp);
      if (!(name in state.boards)) continue;
      delete state.boards[name];
      state.pending = state.pending.filter((n) => n !== name);
      await rm(join(out, "project", name), { force: true });
      await rm(join(out, "shots", name.replace(/\.dc\.html$/, ".png")), { force: true });
      changed = true;
    }
    if (changed) await writeAtomic(join(out, "state.json"), JSON.stringify(state, null, 1));
  }
}

/** Minimal Playwright shapes the renderer uses (loaded at run time). */
interface PwContext {
  route(url: string, h: (r: { abort(): Promise<void> }) => Promise<void>): Promise<void>;
  newPage(): Promise<{ setContent(html: string, o: Record<string, unknown>): Promise<void>; screenshot(o: Record<string, unknown>): Promise<Buffer> }>;
  close(): Promise<void>;
}
interface PwBrowser {
  newContext(o: Record<string, unknown>): Promise<PwContext>;
  close(): Promise<void>;
}

/**
 * The real renderer: Playwright's Chromium (from the KesherAI source folder, or this app's own install; KESHER_CHROME
 * for an installed Chrome), a fresh context per shot with JavaScript disabled, offline, service workers blocked and
 * every request aborted, so the page can only draw what is inside it. Throws "no-browser" when there is no Playwright.
 *
 * @param repos - Folders whose package.json may resolve Playwright (the source folder first).
 * @returns The shot function.
 */
export function playwrightShooter(repos: Array<string | undefined>): ShotFn {
  return async (html, width) => {
    let pw: { chromium: { launch(o?: Record<string, unknown>): Promise<PwBrowser> } } | undefined;
    for (const r of [...repos.filter((x): x is string => !!x).map((x) => join(x, "package.json")), import.meta.url]) {
      try {
        pw = createRequire(r)("playwright") as typeof pw;
        break;
      } catch {
        /* the next place */
      }
    }
    if (!pw) throw new Error("no-browser");
    const browser = await pw.chromium.launch(process.env.KESHER_CHROME ? { executablePath: process.env.KESHER_CHROME } : {});
    try {
      const ctx = await browser.newContext({ javaScriptEnabled: false, offline: true, serviceWorkers: "block", viewport: { width, height: 900 }, deviceScaleFactor: 1, locale: "he-IL", colorScheme: "dark" });
      await ctx.route("**/*", (r) => r.abort());
      const page = await ctx.newPage();
      await page.setContent(html, { waitUntil: "load", timeout: 15_000 });
      const png = await page.screenshot({ fullPage: true, type: "png", animations: "disabled", timeout: 20_000 });
      await ctx.close();
      return png;
    } finally {
      await browser.close();
    }
  };
}

/** Whether Playwright resolves from one of `repos` (or this app's own install). */
function hasPlaywright(repos: Array<string | undefined>): boolean {
  for (const r of [...repos.filter((x): x is string => !!x).map((x) => join(x, "package.json")), import.meta.url]) {
    try {
      createRequire(r).resolve("playwright");
      return true;
    } catch {
      /* the next place */
    }
  }
  return false;
}

/**
 * The renderer KesherAI uses: the PC's own browser (Edge on Windows; Chrome, Chromium, Brave or Edge elsewhere;
 * system-browser.ts), so a normal install needs no download; Playwright (a source checkout) only when no browser is
 * installed. Both lock the page down the same way.
 *
 * @param repos - Folders whose package.json may resolve Playwright (the source folder first).
 * @param find - Finds the system browser (tests).
 * @returns The shot function, and whether either renderer is there now.
 */
export function designShooter(repos: Array<string | undefined>, find: () => string | undefined = () => findSystemBrowser({ home: process.env.HOME })): { shoot: ShotFn; available: () => boolean } {
  const system = systemBrowserShooter(find);
  const pw = playwrightShooter(repos);
  return {
    shoot: (html, width) => (find() ? system(html, width) : pw(html, width)),
    available: () => !!find() || hasPlaywright(repos),
  };
}
