/**
 * index.html of the public design site: the design document as a canvas, like a design-tool artboard view. One
 * zoomable, pannable canvas per category (a tab bar on top), every board as artboards placed directly on the canvas
 * (the 1280 px desktop picture with the 390 px phone picture beside it, a small label above: titles, screen, date),
 * the newest board of each category marked, and a redesign's old board beside the new one.
 * The page is static: canvas.css and canvas.js (with canvas-math.js) next to it, no external fonts, scripts or images,
 * and a Content-Security-Policy that only allows the site's own files.
 */
import type { SiteBoard, SiteGroup } from "./publish-site.js";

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

/**
 * The artboards of one board: desktop then phone, each a link to its picture. The canvas loads the small WebP
 * (`data-thumb`) while the board is drawn small and the full PNG (`data-src`) only once it is drawn larger.
 */
function artboards(b: SiteBoard): string {
  return `<div class="abs">${b.images.map((i) => {
    const size = i.width && i.height ? ` width="${i.width}" height="${i.height}"` : "";
    const thumb = i.thumb ? ` data-thumb="${esc(versioned(i.thumb, i.sha256))}"` : "";
    return `<a class="ab ${i.viewport}" href="${esc(versioned(i.file, i.sha256))}" draggable="false"><img data-src="${esc(versioned(i.file, i.sha256))}"${thumb} alt="${esc(`${b.titleEn} · ${i.viewport}`)}"${size} draggable="false"></a>`;
  }).join("")}</div>`;
}

/** The small label above a board (scales against the zoom so it stays readable). */
function label(b: SiteBoard, date: string): string {
  const badge = b.newest ? `<span class="badge">החדש ביותר · Newest</span>` : "";
  return `<div class="lbl"><div class="t1">${badge}<span dir="auto">${esc(b.title)}</span></div><div class="t2" dir="ltr">${esc(b.titleEn)}</div><div class="t3"><code dir="ltr">${esc(b.route)}</code>${date ? ` · <time dir="ltr" datetime="${esc(b.date!)}">${esc(date)}</time>` : ""}${b.replaces ? " · עיצוב מחודש · Redesign" : ""}</div></div>`;
}

/** One board on the canvas: its label and artboards, or for a redesign the old board ("before") beside the new one. */
function unit(b: SiteBoard, byId: Map<string, SiteBoard>, fresh: boolean): string {
  const old = b.replaces ? byId.get(b.replaces) : undefined;
  const search = [b.id, b.title, b.titleEn, b.route, old?.title ?? "", old?.titleEn ?? ""].join(" ").toLowerCase();
  const body = old
    ? `<div class="pair"><div class="ver old"><div class="vcap">לפני · Before</div>${artboards(old)}</div><div class="ver new"><div class="vcap">אחרי · After</div>${artboards(b)}</div></div>`
    : artboards(b);
  return `<article class="unit${b.newest ? " newest" : ""}${old ? " redesign" : ""}" id="b-${esc(b.id)}" data-s="${esc(search)}"${fresh ? ` data-fresh="1"` : ""}>${label(b, formatDate(b.date))}${body}</article>`;
}

/**
 * index.html: the design document. Boards replaced by a redesign are shown only beside their new board.
 * @param groups The categories (from collectGroups).
 * @param assetV A hash of canvas.css / canvas.js, added to their links (`?v=`) so a new version is never read from cache.
 * @returns The page.
 */
export function renderIndexHtml(groups: SiteGroup[], assetV?: string): string {
  const av = assetV ? `?v=${esc(assetV)}` : "";
  const byId = new Map(groups.flatMap((g) => g.boards.map((b) => [b.id, b] as const)));
  let top: { g: SiteGroup; b: SiteBoard } | undefined;
  let total = 0;
  const worlds = groups.map((g) => {
    const shown = g.boards.filter((b) => !b.replacedBy);
    total += shown.length;
    const newest = shown.find((b) => b.newest);
    if (newest && (!top || (newest.date ?? "") > (top.b.date ?? ""))) top = { g, b: newest };
    const cut = newest?.date ? Date.parse(newest.date) - FRESH_MS : Infinity;
    const units = shown.map((b) => unit(b, byId, b.newest === true || (!!b.date && Date.parse(b.date) >= cut))).join("");
    return `<section class="world" id="c-${esc(g.slug)}" data-cat="${esc(g.slug)}" aria-label="${esc(g.group)}"${g.pdf ? ` data-pdf="${esc(g.pdf)}"` : ""}><h2 class="wtitle" dir="auto">${esc(g.group)}</h2><div class="flow">${units}</div></section>`;
  }).join("\n");
  const tabs = groups.map((g) => `<a class="tab" href="#c-${esc(g.slug)}" data-cat="${esc(g.slug)}"><span dir="auto">${esc(g.group)}</span> <span class="n">${g.boards.filter((b) => !b.replacedBy).length}</span></a>`).join("");
  const newestLink = top ? `<a class="top-new" href="#b-${esc(top.b.id)}"><span class="badge">החדש ביותר · Newest</span> <span dir="auto">${esc(top.b.title)}</span> <span class="muted">${esc(top.g.group)}${top.b.date ? ` · ${esc(formatDate(top.b.date))}` : ""}</span></a>` : "";
  const btn = (act: string, text: string, title: string): string => `<button type="button" data-act="${act}" title="${title}" aria-label="${title}">${text}</button>`;
  return `<!doctype html>
<html lang="he" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'">
<meta name="referrer" content="no-referrer">
<title>KesherAI · מסמך העיצוב · Design document</title>
<link rel="stylesheet" href="canvas.css${av}">
<script type="module" src="canvas.js${av}"></script>
</head>
<body>
<header class="bar">
<h1><span>KesherAI</span> · מסמך העיצוב <span class="muted">· Design document · ${total}</span></h1>
${newestLink}
<div class="find"><input id="q" type="search" placeholder="חיפוש · Search" aria-label="חיפוש לוחות · Search boards" autocomplete="off"><label class="chk"><input id="only-new" type="checkbox"> רק החדשים · Only newest</label></div>
</header>
<nav class="tabs" aria-label="קטגוריות · Categories">${tabs}</nav>
<main class="stage" id="stage" tabindex="0" aria-label="קנבס העיצוב: גלגלת או צביטה להגדלה, גרירה להזזה · Design canvas: wheel or pinch to zoom, drag to pan">
${worlds}
<p class="empty" hidden>אין לוחות שמתאימים · No boards match</p>
<div class="tools" role="toolbar" aria-label="תצוגה · View">${btn("out", "−", "הקטנה · Zoom out (−)")}<output id="pct" aria-live="polite">100%</output>${btn("in", "+", "הגדלה · Zoom in (+)")}${btn("fit", "⤢", "הכל במסך · Fit all (0)")}${btn("one", "1:1", "100% (1)")}<button type="button" data-act="lb" aria-pressed="true" title="לחיצה פותחת תמונה · Click opens the picture" aria-label="לחיצה פותחת תמונה · Click opens the picture">⧉</button><a id="pdf" class="pdf" href="#" hidden>PDF</a></div>
</main>
<dialog id="lb" aria-label="תמונה · Picture"><button type="button" class="x" aria-label="סגירה · Close">✕</button><img alt=""></dialog>
<footer class="links"><a href="index.md">index.md</a> · <a href="boards.json">boards.json</a></footer>
</body>
</html>
`;
}
