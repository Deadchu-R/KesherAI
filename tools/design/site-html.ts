/**
 * index.html of the public design site: the design document as a canvas, like a design-tool artboard view. ONE
 * zoomable, pannable board with every design (Roee, 8.12): each category is a row, the category bar on top jumps
 * between the rows and marks the row in view; every board as artboards placed directly on the canvas
 * (the 1280 px desktop picture with the 390 px phone picture beside it, a small label above: titles, screen, date),
 * the newest board of each category marked, and a redesign's old board beside the new one.
 * The page is static: canvas.css and canvas.js (with canvas-math.js) next to it, no external fonts, scripts or images,
 * and a Content-Security-Policy that only allows the site's own files.
 *
 * index.html itself is only the frame (bar, category chips, one empty canvas, toolbar): the boards are in a small
 * index, boards-index.json ({@link canvasIndex}), that canvas.js fetches once (and keeps for the next visit), and a
 * board's DOM is built only while it is near the screen (2026-12-07: with ~582 boards in the page it barely opened).
 */
import { createHash } from "node:crypto";
import type { SiteBoard, SiteGroup } from "./publish-site.js";
import { unitLayout } from "./site/canvas-math.js";

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** How long after a category's newest change a board still counts as "newest" for the filter (one working session). */
const FRESH_MS = 24 * 3600 * 1000;

/**
 * A date as the reader in Israel sees it: 07.12.2026 21:40.
 * @param iso An ISO time.
 * @returns The local date and time, or "" for no or a bad date.
 */
export function formatDate(iso: string | undefined): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return "";
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return `${p.day}.${p.month}.${p.year} ${p.hour}:${p.minute}`;
}

/**
 * A site file's URL with its picture's hash as `?v=`: a new render gets a new URL, so a browser (or a cache in
 * between) never shows an old picture and may keep the same one as long as it likes.
 */
const versioned = (file: string, sha?: string): string => (sha ? `${file}?v=${sha.slice(0, 12)}` : file);

/** The boards index file next to index.html (fetched by canvas.js when the page opens). */
export const CANVAS_INDEX_FILE = "boards-index.json";

/** One artboard in the canvas index: desktop or phone, its picture, the small WebP, the picture's pixel size. */
export interface CanvasArt {
  vp: "desktop" | "phone";
  /** The full PNG (hash-versioned URL, relative to the site). */
  src: string;
  /** The small WebP shown while the board is drawn small, when one was made. */
  th?: string;
  w?: number;
  h?: number;
}
/** One board in the canvas index: what canvas.js needs to place it and build its DOM when it comes near the screen. */
export interface CanvasBoard {
  id: string;
  /** Hebrew title, English title, screen route. */
  t: string;
  te: string;
  r: string;
  /** When it last changed: ISO time and the Israel-time text shown in the label. */
  iso?: string;
  d?: string;
  /** 1 for the category's newest board. */
  n?: 1;
  /** 1 when it changed within a day of the category's newest (the "only newest" filter). */
  f?: 1;
  /** 1 when it waits for the owner's approval (the "waiting for approval" filter). */
  p?: 1;
  /** Lower-case search text (ids, titles, route, and the old board's titles for a redesign). */
  s: string;
  /** Content hash: changes whenever its pictures or texts change. */
  k: string;
  /** The box size on the canvas in world pixels (unitLayout in canvas-math.js). */
  w: number;
  h: number;
  a: CanvasArt[];
  /** For a redesign: the old board shown beside it ("before"). */
  old?: { id: string; a: CanvasArt[] };
}
/** One category in the canvas index. */
export interface CanvasCategory {
  slug: string;
  group: string;
  pdf?: string;
  boards: CanvasBoard[];
}
/** The canvas index (boards-index.json). */
export interface CanvasIndex {
  v: 1;
  /** The newest board of the whole site. */
  newest?: { slug: string; id: string };
  cats: CanvasCategory[];
}

/** A board's pictures for the index. */
function arts(b: SiteBoard): CanvasArt[] {
  return b.images.map((i) => ({
    vp: i.viewport,
    src: versioned(i.file, i.sha256),
    ...(i.thumb ? { th: versioned(i.thumb, i.sha256) } : {}),
    ...(i.width && i.height ? { w: i.width, h: i.height } : {}),
  }));
}

/**
 * The canvas index: every shown board with its texts, pictures and box size, per category. A board replaced by a
 * redesign is not listed on its own; it rides along as its new board's `old`.
 * @param groups The categories (from collectGroups).
 * @returns The index (written as boards-index.json).
 */
export function canvasIndex(groups: SiteGroup[]): CanvasIndex {
  const byId = new Map(groups.flatMap((g) => g.boards.map((b) => [b.id, b] as const)));
  let top: { slug: string; id: string; date: string } | undefined;
  const cats = groups.map((g): CanvasCategory => {
    const shown = g.boards.filter((b) => !b.replacedBy);
    const newest = shown.find((b) => b.newest);
    if (newest && (!top || (newest.date ?? "") > top.date)) top = { slug: g.slug, id: newest.id, date: newest.date ?? "" };
    const cut = newest?.date ? Date.parse(newest.date) - FRESH_MS : Infinity;
    const boards = shown.map((b): CanvasBoard => {
      const old = b.replaces ? byId.get(b.replaces) : undefined;
      const a = arts(b);
      const oldA = old ? arts(old) : undefined;
      const box = unitLayout(oldA ? { a, old: { a: oldA } } : { a });
      const fresh = b.newest === true || (!!b.date && Date.parse(b.date) >= cut);
      const s = [b.id, b.title, b.titleEn, b.route, old?.title ?? "", old?.titleEn ?? ""].join(" ").toLowerCase();
      const k = createHash("sha256").update(JSON.stringify([b.title, b.titleEn, b.route, b.date, a, old?.id, oldA])).digest("hex").slice(0, 12);
      const d = formatDate(b.date);
      return {
        id: b.id, t: b.title, te: b.titleEn, r: b.route,
        ...(d ? { iso: b.date!, d } : {}),
        ...(b.newest ? { n: 1 as const } : {}),
        ...(fresh ? { f: 1 as const } : {}),
        ...(b.waiting ? { p: 1 as const } : {}),
        s, k, w: box.w, h: box.h, a,
        ...(old && oldA ? { old: { id: old.id, a: oldA } } : {}),
      };
    });
    return { slug: g.slug, group: g.group, ...(g.pdf ? { pdf: g.pdf } : {}), boards };
  });
  return { v: 1, ...(top ? { newest: { slug: top.slug, id: top.id } } : {}), cats };
}

/**
 * The canvas index as the file's text (one line: it is read by the canvas, not by people; boards.json is the readable one).
 * @param groups The categories.
 */
export function canvasIndexJson(groups: SiteGroup[]): string {
  return JSON.stringify(canvasIndex(groups));
}

/**
 * index.html: the frame of the design document. The boards come from boards-index.json (see {@link canvasIndex}).
 * @param groups The categories (from collectGroups).
 * @param assetV A hash of canvas.css / canvas.js, added to their links (`?v=`) so a new version is never read from cache.
 * @param indexV A hash of boards-index.json, added to its URL, so a new publish is fetched and an unchanged one is kept.
 * @returns The page.
 */
export function renderIndexHtml(groups: SiteGroup[], assetV?: string, indexV?: string): string {
  const av = assetV ? `?v=${esc(assetV)}` : "";
  const indexUrl = `${CANVAS_INDEX_FILE}${indexV ? `?v=${esc(indexV)}` : ""}`;
  let top: { g: SiteGroup; b: SiteBoard } | undefined;
  let total = 0;
  for (const g of groups) {
    const shown = g.boards.filter((b) => !b.replacedBy);
    total += shown.length;
    const newest = shown.find((b) => b.newest);
    if (newest && (!top || (newest.date ?? "") > (top.b.date ?? ""))) top = { g, b: newest };
  }
  // One world for every category (canvas.js lays the rows out); #c-<slug> links jump to a row.
  const worlds = `<section class="world" id="world" aria-label="כל העיצובים · All designs"><div class="flow"></div></section>`;
  const tabs = groups.map((g) => `<a class="tab" href="#c-${esc(g.slug)}" data-cat="${esc(g.slug)}"><span dir="auto">${esc(g.group)}</span> <span class="n">${g.boards.filter((b) => !b.replacedBy).length}</span></a>`).join("");
  const waiting = groups.reduce((n, g) => n + g.boards.filter((b) => b.waiting && !b.replacedBy).length, 0);
  const newestLink = top ? `<a class="top-new" href="#b-${esc(top.b.id)}"><span class="badge">החדש ביותר · Newest</span> <span dir="auto">${esc(top.b.title)}</span> <span class="muted">${esc(top.g.group)}${top.b.date ? ` · ${esc(formatDate(top.b.date))}` : ""}</span></a>` : "";
  const btn = (act: string, text: string, title: string): string => `<button type="button" data-act="${act}" title="${title}" aria-label="${title}">${text}</button>`;
  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>KesherAI · מסמך העיצוב · Design document</title>
<link rel="stylesheet" href="canvas.css${av}">
<link rel="preload" href="${indexUrl}" as="fetch" crossorigin="anonymous">
<script type="module" src="canvas.js${av}"></script>
</head>
<body>
<header class="bar">
<h1><span>KesherAI</span> · מסמך העיצוב <span class="muted">· Design document · ${total}</span></h1>
${newestLink}
<div class="find"><button type="button" id="only-waiting" class="wait" aria-pressed="false">מחכה לאישור · Waiting for approval <span class="n">${waiting}</span></button><input id="q" type="search" placeholder="חיפוש · Search" aria-label="חיפוש לוחות · Search boards" autocomplete="off"><label class="chk"><input id="only-new" type="checkbox"> רק החדשים · Only newest</label></div>
</header>
<nav class="tabs" aria-label="קפיצה לקטגוריה · Jump to a category">${tabs}</nav>
<main class="stage" id="stage" tabindex="0" data-index="${indexUrl}" aria-label="קנבס העיצוב: גלגלת או צביטה להגדלה, גרירה להזזה · Design canvas: wheel or pinch to zoom, drag to pan">
${worlds}
<p class="empty" data-none="אין לוחות שמתאימים · No boards match" data-none-waiting="אין כרגע לוחות שמחכים לאישור · No boards are waiting for approval" data-fail="לא ניתן לטעון את הלוחות · Could not load the boards">טוען… · Loading…</p>
<noscript><p class="empty">הקנבס צריך JavaScript · The canvas needs JavaScript: <a href="index.md">index.md</a></p></noscript>
<div class="tools" role="toolbar" aria-label="תצוגה · View">${btn("out", "−", "הקטנה · Zoom out (−)")}<output id="pct" aria-live="polite">100%</output>${btn("in", "+", "הגדלה · Zoom in (+)")}${btn("fit", "⤢", "הכל במסך · Fit all (0)")}${btn("one", "1:1", "100% (1)")}<button type="button" data-act="lb" aria-pressed="true" title="לחיצה פותחת תמונה · Click opens the picture" aria-label="לחיצה פותחת תמונה · Click opens the picture">⧉</button><a id="pdf" class="pdf" href="#" hidden>PDF</a></div>
</main>
<dialog id="lb" aria-label="תמונה · Picture"><button type="button" class="x" aria-label="סגירה · Close">✕</button><img alt=""></dialog>
<footer class="links"><a href="index.md">index.md</a> · <a href="boards.json">boards.json</a></footer>
</body>
</html>
`;
}
