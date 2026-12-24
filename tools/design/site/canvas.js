// The design document canvas: ONE zoomable, pannable board with every design on it (Roee, 8.12), like a design tool.
// Each category is a horizontal row (its label at the row's start, its boards along it); the category bar on top jumps
// to a row (a smooth pan and zoom) and marks the row in view.
// Mouse: wheel zooms toward the cursor (Shift+wheel pans), drag pans (left or middle button, Space+drag too).
// Touch: one finger pans, two fingers pinch-zoom. Keys: + − zoom, 0 fit all, 1 for 100%, arrows pan, PageUp/PageDown
// the previous/next row. The view is kept for this tab (sessionStorage).
//
// index.html is only the frame. The boards come from a small index (boards-index.json: texts, picture URLs and each
// board's box size), fetched once when the page opens (preloaded by index.html; its URL carries its hash, so the
// browser's cache keeps it until a publish changes it). Places are worked out from the index (canvas-math.js
// rowsLayout: each board centred in its slot, a too-tall one scaled down whole), and only the rows and boards near the
// screen have DOM (visibleInRows), so hundreds of boards cost a few dozen elements; a pan or zoom only changes one
// transform on the world layer.
// Pictures load only when their artboard is on screen and drawn large enough: first a small WebP, and the full PNG
// only once the board is drawn larger than that and the zoom has rested. A click on an artboard opens its picture
// (the toolbar's ⧉ turns that off); a double click zooms to the board. No frameworks, no external files.
/* global devicePixelRatio, document, window, sessionStorage, localStorage, requestAnimationFrame, setTimeout, clearTimeout, matchMedia, location, history, fetch, URL */
import { clampPan, fitRect, newestFirst, overlaps, pictureFor, pinchView, rowAt, rowsLayout, rowView, stepScale, unitLayout, visibleInRows, wheelScale, worldView, zoomAt } from "./canvas-math.js";

document.documentElement.classList.add("js");

const stage = /** @type {HTMLElement} */ (document.getElementById("stage"));
const world = /** @type {HTMLElement} */ (document.getElementById("world"));
const flow = /** @type {HTMLElement} */ (world.querySelector(".flow"));
const tabs = /** @type {HTMLAnchorElement[]} */ ([...document.querySelectorAll(".tab")]);
const pct = /** @type {HTMLOutputElement} */ (document.getElementById("pct"));
const pdf = /** @type {HTMLAnchorElement} */ (document.getElementById("pdf"));
const q = /** @type {HTMLInputElement} */ (document.getElementById("q"));
const onlyNew = /** @type {HTMLInputElement} */ (document.getElementById("only-new"));
const waitBtn = /** @type {HTMLButtonElement} */ (document.getElementById("only-waiting"));
const tabBar = /** @type {HTMLElement} */ (document.querySelector(".tabs"));
const empty = /** @type {HTMLElement} */ (document.querySelector(".empty"));
const lb = /** @type {HTMLDialogElement} */ (document.getElementById("lb"));
const lbImg = /** @type {HTMLImageElement} */ (lb.querySelector("img"));
const lbBtn = /** @type {HTMLButtonElement} */ (document.querySelector('[data-act="lb"]'));
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

/**
 * @typedef {{vp:"desktop"|"phone", src:string, th?:string, w?:number, h?:number}} Art
 * @typedef {{id:string, t:string, te:string, r:string, iso?:string, d?:string, n?:1, f?:1, p?:1, s:string, k:string, w:number, h:number, a:Art[], old?:{id:string,a:Art[]}}} Board
 * @typedef {{slug:string, group:string, pdf?:string, boards:Board[]}} Cat
 * @typedef {{x:number,y:number,w:number,h:number,s:number}} Box
 * @typedef {{b: Board, el: HTMLElement, box: Box, abs: Array<{img: HTMLImageElement, r: {x:number,y:number,w:number,h:number}}>}} Mounted
 */

/** @type {{x:number,y:number,s:number} | undefined} The view kept for this tab. */
const kept = readJson(sessionStorage, "kd-view");
let lightbox = localStorage.getItem("kd-lightbox") !== "0";
/** @type {Map<string, Cat>} The index, per category slug. */
const cats = new Map();
/** The one row of the "waiting for approval" view: the waiting boards of every category, newest first. */
const WAITING = { slug: "waiting", group: "מחכה לאישור · Waiting for approval", pdf: undefined, boards: [] };
let onlyWaiting = false;
/** @type {Map<string, Board[]>} Each category's boards that pass the search and filter. */
const shown = new Map();
/** @type {string[]} The categories drawn as rows, top to bottom (those with boards to show). */
let order = [];
/** @type {ReturnType<typeof rowsLayout>} */
let lay = rowsLayout([]);
let view = { x: 0, y: 0, s: 1 };
let size = { w: 1, h: 1 };
/** The row the category bar marks (-1: none yet). */
let active = -1;
/** @type {Map<string, Mounted>} Boards whose DOM is on the canvas now. */
const mounted = new Map();
/** @type {Map<number, HTMLElement>} Row bands (with their labels) on the canvas now, per row. */
const labels = new Map();
/** @type {Map<string, HTMLElement>} Boards taken off the canvas lately, kept to put back as they were (newest last). */
const spare = new Map();
/** How many taken-off boards are kept (their pictures stay loaded; the rest are let go). */
const SPARE_MAX = 60;

/** Reads JSON from storage, or undefined. */
function readJson(store, key) {
  try { return JSON.parse(store.getItem(key) ?? "null") ?? undefined; } catch { return undefined; }
}
/** The viewport size. */
function stageSize() {
  return { w: stage.clientWidth || 1, h: stage.clientHeight || 1 };
}

// ---- The boards index ----
/**
 * The boards index, fetched from the page's own `data-index` (same site only). index.html preloads it, and its URL
 * carries its hash, so the browser's cache keeps it until a publish changes it.
 * @returns {Promise<{cats: Cat[]}>} The index.
 */
async function loadIndex() {
  const url = stage.dataset.index ?? "";
  if (new URL(url, location.href).origin !== location.origin) throw new Error("index is not on this site");
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) throw new Error(`index: HTTP ${res.status}`);
  const data = await res.json();
  if (!Array.isArray(data?.cats)) throw new Error("index: bad file");
  return data;
}

// ---- Board DOM, built only while a board is near the screen ----
/**
 * Makes an element with a class and optional text (text is set as text, never as HTML).
 * @param {string} tag The tag.
 * @param {string} [cls] Its class.
 * @param {string} [text] Its text.
 */
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}
/**
 * One board's DOM: the label above it and its artboards (each a link to its picture), placed by unitLayout; for a
 * redesign the old board ("before") beside the new one ("after").
 * @param {Board} b The board.
 * @returns {HTMLElement} The board element (not yet on the canvas).
 */
function buildUnit(b) {
  const u = el("article", `unit${b.n ? " newest" : ""}${b.old ? " redesign" : ""}`);
  u.id = `b-${b.id}`;
  u.dataset.k = b.k;
  u.style.width = `${b.w}px`;
  u.style.height = `${b.h}px`;
  const lbl = el("div", "lbl");
  const t1 = el("div", "t1");
  if (b.n) t1.append(el("span", "badge", "החדש ביותר · Newest"));
  const title = el("span", "", b.t);
  title.dir = "auto";
  t1.append(title);
  const t2 = el("div", "t2", b.te);
  t2.dir = "ltr";
  const t3 = el("div", "t3");
  const code = el("code", "", b.r);
  code.dir = "ltr";
  t3.append(code);
  if (b.d) {
    const time = el("time", "", b.d);
    time.dir = "ltr";
    if (b.iso) time.dateTime = b.iso;
    t3.append(" · ", time);
  }
  if (b.old) t3.append(" · עיצוב מחודש · Redesign");
  lbl.append(t1, t2, t3);
  u.append(lbl);
  const box = unitLayout(b);
  for (const v of box.vers) {
    const ver = el("div", `ver ${v.old ? "old" : "new"}`);
    Object.assign(ver.style, { left: `${v.x}px`, width: `${v.w}px`, height: `${v.h}px` });
    ver.append(el("div", "vcap", v.old ? "לפני · Before" : "אחרי · After"));
    u.append(ver);
  }
  for (const r of box.abs) {
    const art = /** @type {Art} */ ((r.old ? b.old?.a : b.a)?.[r.i]);
    const a = /** @type {HTMLAnchorElement} */ (el("a", `ab ${art.vp}${r.old ? " old" : ""}`));
    a.href = art.src;
    a.draggable = false;
    Object.assign(a.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
    const img = /** @type {HTMLImageElement} */ (el("img"));
    img.dataset.src = art.src;
    if (art.th) img.dataset.thumb = art.th;
    img.alt = `${b.te} · ${art.vp}`;
    img.draggable = false;
    if (art.w && art.h) { img.width = art.w; img.height = art.h; }
    a.append(img);
    u.append(a);
  }
  return u;
}

/**
 * Puts a board on the canvas (reusing its kept element when its content is the same), centred in its slot and scaled
 * down whole when its slot is smaller than it.
 * @param {Board} b The board.
 * @param {Box} box Its place in the world (rowsLayout).
 */
function mount(b, box) {
  let u = spare.get(b.id);
  spare.delete(b.id);
  if (!u || u.dataset.k !== b.k) u = buildUnit(b);
  u.style.left = `${box.x}px`;
  u.style.top = `${box.y}px`;
  u.style.transform = box.s < 1 ? `scale(${box.s})` : "";
  flow.append(u);
  const imgs = /** @type {HTMLImageElement[]} */ ([...u.querySelectorAll(".ab img")]);
  mounted.set(b.id, { b, el: u, box, abs: unitLayout(b).abs.map((r, i) => ({ img: imgs[i], r: { x: box.x + r.x * box.s, y: box.y + r.y * box.s, w: r.w * box.s, h: r.h * box.s } })) });
}
/**
 * Takes a board off the canvas, keeping its element (and loaded pictures) for a while in case it comes back.
 * @param {string} id The board id.
 */
function unmount(id) {
  const m = mounted.get(id);
  if (!m) return;
  m.el.remove();
  mounted.delete(id);
  spare.set(id, m.el);
  if (spare.size > SPARE_MAX) spare.delete(/** @type {string} */ (spare.keys().next().value));
}

/**
 * A row's band: a faint strip as wide as the row, with the category's name and board count at its start (they wrap
 * inside the label box, never outside). The band is what a far zoom shows instead of boards too small to see.
 * @param {number} i The row.
 * @returns {HTMLElement} The band (not yet on the canvas).
 */
function buildRow(i) {
  const c = /** @type {Cat} */ (onlyWaiting ? WAITING : cats.get(order[i]));
  const r = lay.rows[i];
  const e = el("div", "row");
  Object.assign(e.style, { left: `${lay.w - r.w}px`, top: `${r.y}px`, width: `${r.w}px`, height: `${r.h}px` });
  const lbl = el("div", "rowlbl");
  lbl.style.width = `${r.label.w}px`;
  const name = el("h2", "", c.group);
  name.dir = "auto";
  lbl.append(name, el("span", "n", `${shown.get(order[i])?.length ?? 0} לוחות · boards`));
  e.append(lbl);
  e.id = `row-${c.slug}`;
  return e;
}
/** A row's band in world pixels (the row is RTL: it ends at the world's right edge). */
const rowRect = (i) => ({ x: lay.w - lay.rows[i].w, y: lay.rows[i].y, w: lay.rows[i].w, h: lay.rows[i].h });
/** Boards drawn narrower than this many screen pixels get no DOM (their row's band stands for them). */
const MIN_BOARD_PX = 16;

/** Screen room above a row for its boards' labels (three lines of 13 px text and a gap) when jumping to it. */
const LABEL_TOP = 64;
/** Room kept above a board for its label (world pixels at 100%, grows as the zoom shrinks it). */
const LABEL_ROOM = 160;
/**
 * Keeps only the rows and boards near the screen on the canvas: those within half a screen are put on, those more
 * than a screen and a half away are taken off (the gap between the two stops a board flickering at the edge).
 */
function cull() {
  const st = stageSize();
  const room = LABEL_ROOM / Math.max(0.05, view.s);
  const grow = (r) => ({ x: r.x, y: r.y - room, w: r.w, h: r.h + room });
  const near = visibleInRows(lay, grow(worldView(view, st, Math.max(st.w, st.h) * 0.5)));
  const far = worldView(view, st, Math.max(st.w, st.h) * 1.5);
  const tiny = (box) => box.w * view.s < MIN_BOARD_PX;
  for (const [id, m] of mounted) if (tiny(m.box) || !overlaps(grow(m.box), far)) unmount(id);
  for (const [i, e] of labels) if (!lay.rows[i] || !overlaps(rowRect(i), far)) { e.remove(); labels.delete(i); }
  for (const i of near.rows) if (!labels.has(i)) { const e = buildRow(i); flow.prepend(e); labels.set(i, e); }
  for (const [i, j] of near.boards) {
    const b = /** @type {Board[]} */ (shown.get(order[i]))[j];
    const box = lay.rows[i].boxes[j];
    if (!mounted.has(b.id) && !tiny(box)) mount(b, box);
  }
}

/** Lays out every shown category as a row (from the index; no board's DOM is measured) and starts the canvas afresh. */
function measure() {
  for (const id of [...mounted.keys()]) unmount(id);
  for (const e of labels.values()) e.remove();
  labels.clear();
  order = (onlyWaiting ? [WAITING.slug] : [...cats.keys()]).filter((slug) => (shown.get(slug)?.length ?? 0) > 0);
  lay = rowsLayout(order.map((slug) => /** @type {Board[]} */ (shown.get(slug)).map((b) => ({ w: b.w, h: b.h }))), { rtl: true });
  size = { w: Math.max(1, lay.w), h: Math.max(1, lay.h) };
  world.style.width = flow.style.width = `${size.w}px`;
  world.style.height = flow.style.height = `${size.h}px`;
  active = -1;
}

let frame = 0;
/**
 * Applies the view to the world layer (one transform) and the dot grid; on the next frame puts on the boards near,
 * loads pictures in sight and marks the row in view on the category bar.
 * @param {boolean | "jump"} [animate] Animate the move ("jump": the longer glide of a category jump).
 */
function apply(animate = false) {
  view = clampPan(view, size, stageSize());
  const glide = !!animate && !reduced.matches;
  world.classList.toggle("anim", glide && animate !== "jump");
  world.classList.toggle("jump", glide && animate === "jump");
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
  world.style.setProperty("--inv", String(1 / view.s));
  const dot = 24 * view.s >= 8 ? 24 * view.s : 24 * view.s * Math.ceil(8 / (24 * view.s));
  stage.style.setProperty("--dot", `${dot}px`);
  stage.style.setProperty("--dx", `${view.x % dot}px`);
  stage.style.setProperty("--dy", `${view.y % dot}px`);
  pct.value = `${Math.round(view.s * 100)}%`;
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; cull(); loadVisible(false); markRow(); });
  clearTimeout(fullTimer);
  fullTimer = setTimeout(() => loadVisible(true), SETTLE_MS);
  saveSoon();
}

/** Marks the row in view on the category bar (and its PDF link), only when it changed. */
function markRow() {
  const i = rowAt(lay, view, stageSize());
  if (i === active) return;
  active = i;
  const slug = order[i] ?? "";
  for (const t of tabs) {
    const on = t.dataset.cat === slug;
    t.classList.toggle("on", on);
    if (on) { t.setAttribute("aria-current", "true"); t.scrollIntoView({ block: "nearest", inline: "nearest" }); } else t.removeAttribute("aria-current");
  }
  const c = cats.get(slug);
  pdf.hidden = !c?.pdf;
  if (c?.pdf) pdf.href = c.pdf;
}

/** How long the zoom must rest before full pictures load (a pinch or wheel does not start dozens of downloads). */
const SETTLE_MS = 220;
let fullTimer = 0;
/**
 * Starts loading the pictures in sight at the current zoom: small ones at once, full ones only when `full` (the zoom
 * has rested). A picture only moves up (none, then thumb, then full), never back.
 * @param {boolean} full Whether full pictures may load now.
 */
function loadVisible(full) {
  const st = stageSize();
  const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
  for (const m of mounted.values()) for (const b of m.abs) {
    const d = b.img.dataset;
    if (d.level === "full") continue;
    const want = pictureFor(b.r, view, st, dpr, !!d.thumb);
    if (want === "thumb" && !d.level) { b.img.src = /** @type {string} */ (d.thumb); d.level = "thumb"; }
    else if (want === "full" && (full || !d.thumb)) { b.img.src = /** @type {string} */ (d.src); d.level = "full"; }
    else if (want === "full" && !d.level) { b.img.src = /** @type {string} */ (d.thumb); d.level = "thumb"; }
  }
}

let saveTimer = 0;
/** Keeps the view for this browser tab (debounced). */
function saveSoon() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => sessionStorage.setItem("kd-view", JSON.stringify(view)), 300);
}

/**
 * Glides to a category's row: its label and first boards, its whole height (the category bar and #c-<slug> links).
 * @param {string} slug The category.
 */
function jump(slug) {
  const i = order.indexOf(slug);
  if (i < 0) return;
  view = rowView(lay, i, stageSize(), 24, 0.5, LABEL_TOP);
  apply("jump");
}

/**
 * Where a board is: its row and its index in the row. An old board of a redesign is found as the board that replaced
 * it (they are shown together).
 * @param {string} id The board id.
 * @returns {{row: number, i: number} | undefined} Its place, or undefined when no shown board matches.
 */
function findBoard(id) {
  for (let row = 0; row < order.length; row++) {
    const i = /** @type {Board[]} */ (shown.get(order[row])).findIndex((b) => b.id === id || b.old?.id === id);
    if (i >= 0) return { row, i };
  }
  return undefined;
}

/** Zooms to fit one board (clears the search when it hides the board). */
function focusBoard(id) {
  let at = findBoard(id);
  if (!at && (q.value || onlyNew.checked || onlyWaiting)) { q.value = ""; onlyNew.checked = false; setWaiting(false); filter(); at = findBoard(id); }
  if (!at) return;
  const box = lay.rows[at.row].boxes[at.i];
  const label = 140 / Math.max(0.05, view.s); // room for the label above the board
  view = fitRect({ x: box.x, y: box.y - label * 0.4, w: box.w, h: box.h + label * 0.4 }, stageSize(), 32, 1);
  apply("jump");
}

/** Opens the place a link points to: #c-<category> or #b-<board>. */
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith("b-")) focusBoard(h.slice(2));
  else if (h.startsWith("c-")) jump(h.slice(2));
}

// ---- Search and the "only newest" filter (across every category; the chips show their match counts) ----
let filterTimer = 0;
/** Works out which boards match the search and filter, and updates the chip counts. */
function runFilter() {
  const words = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const fresh = onlyNew.checked;
  const waiting = [];
  for (const [slug, c] of cats) {
    const list = c.boards.filter((b) => (!fresh || b.f === 1) && (!onlyWaiting || b.p === 1) && words.every((x) => b.s.includes(x)));
    if (onlyWaiting) waiting.push(...list);
    shown.set(slug, list);
    const tab = tabs.find((t) => t.dataset.cat === slug);
    if (tab) { /** @type {HTMLElement} */ (tab.querySelector(".n")).textContent = String(list.length); tab.classList.toggle("none", list.length === 0); }
  }
  shown.set(WAITING.slug, newestFirst(waiting));
}
/** Turns the "waiting for approval" view on or off (the category chips jump between rows it does not have). */
function setWaiting(on) {
  onlyWaiting = on;
  waitBtn.setAttribute("aria-pressed", String(on));
  tabBar.hidden = on;
}
/** Applies the search and filter, then lays out the rows again and shows the first one. */
function filter() {
  runFilter();
  measure();
  view = rowView(lay, 0, stageSize(), 24, 0.5, LABEL_TOP);
  apply(true);
  updateEmpty();
}
/** Shows "No boards match" when no row is left. */
function updateEmpty() {
  if (!cats.size) return; // the index is still loading (or failed): keep that message
  const noneWaiting = onlyWaiting && ![...cats.values()].some((c) => c.boards.some((b) => b.p === 1));
  empty.textContent = (noneWaiting ? empty.dataset.noneWaiting : empty.dataset.none) ?? "";
  empty.hidden = order.length > 0;
}
q.addEventListener("input", () => { clearTimeout(filterTimer); filterTimer = setTimeout(filter, 250); });
onlyNew.addEventListener("change", filter);
waitBtn.addEventListener("click", () => { setWaiting(!onlyWaiting); filter(); });

// ---- Pointer: drag to pan, two fingers to pinch, a click opens the picture ----
/** @type {Map<number, {x:number,y:number}>} */
const pointers = new Map();
let moved = 0;
let space = false;
/** A pointer's position inside the stage. */
function at(e) {
  const r = stage.getBoundingClientRect();
  return { x: e.clientX - r.left, y: e.clientY - r.top };
}
stage.addEventListener("pointerdown", (e) => {
  if (/** @type {HTMLElement} */ (e.target).closest(".tools")) return;
  if (e.pointerType === "mouse" && e.button !== 0 && e.button !== 1) return;
  if (e.button === 1) e.preventDefault(); // no autoscroll
  stage.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, at(e));
  if (pointers.size === 1) moved = 0;
  stage.classList.add("panning");
});
stage.addEventListener("pointermove", (e) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  const now = at(e);
  if (pointers.size >= 2) {
    const [aId, bId] = [...pointers.keys()];
    const other = /** @type {{x:number,y:number}} */ (pointers.get(e.pointerId === aId ? bId : aId));
    view = e.pointerId === aId ? pinchView(view, prev, other, now, other) : pinchView(view, other, prev, other, now);
    moved += 10;
  } else {
    view = { x: view.x + now.x - prev.x, y: view.y + now.y - prev.y, s: view.s };
    moved += Math.abs(now.x - prev.x) + Math.abs(now.y - prev.y);
  }
  pointers.set(e.pointerId, now);
  apply();
});
/** Ends a pointer; a short tap on an artboard opens its picture when the lightbox is on. */
function up(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (!pointers.size) stage.classList.remove("panning");
  if (e.type === "pointerup" && moved < 6 && !pointers.size && !space && e.button === 0) {
    const ab = /** @type {HTMLAnchorElement | null} */ (/** @type {HTMLElement} */ (e.target).closest?.(".ab") ?? document.elementFromPoint(e.clientX, e.clientY)?.closest(".ab") ?? null);
    if (ab && lightbox) openPicture(ab.getAttribute("href") ?? "");
  }
}
stage.addEventListener("pointerup", up);
stage.addEventListener("pointercancel", up);
// Links on the canvas never navigate by mouse or touch (a drag would follow them); Enter on a focused board still works.
stage.addEventListener("click", (e) => {
  const ab = /** @type {HTMLElement} */ (e.target).closest(".ab");
  if (!ab) return;
  e.preventDefault();
  if (e.detail === 0 && lightbox) openPicture(ab.getAttribute("href") ?? "");
});
stage.addEventListener("dblclick", (e) => {
  const u = /** @type {HTMLElement} */ (e.target).closest(".unit");
  if (u) focusBoard(u.id.slice(2));
});
stage.addEventListener("wheel", (e) => {
  e.preventDefault();
  const p = at(e);
  if (e.shiftKey && !e.ctrlKey) view = { x: view.x - (e.deltaY || e.deltaX), y: view.y, s: view.s };
  else view = zoomAt(view, p.x, p.y, wheelScale(view.s, e.deltaY, e.deltaMode, e.ctrlKey));
  apply();
}, { passive: false });
// Safari's trackpad pinch comes as gesture events: keep the page itself from zooming.
for (const t of ["gesturestart", "gesturechange"]) document.addEventListener(t, (e) => e.preventDefault());

// ---- Toolbar and keys ----
/** Zooms one step in or out around the middle of the canvas. */
function step(dir) {
  const st = stageSize();
  view = zoomAt(view, st.w / 2, st.h / 2, stepScale(view.s, dir));
  apply(true);
}
/** Zooms to 100% around the middle. */
function actual() {
  const st = stageSize();
  view = zoomAt(view, st.w / 2, st.h / 2, 1);
  apply(true);
}
/** Shows the whole canvas. */
function fitAll() {
  view = fitRect({ x: 0, y: 0, w: size.w, h: size.h }, stageSize(), 24, 1);
  apply(true);
}
/** Turns "a click opens the picture" on or off (kept in this browser). */
function setLightbox(on) {
  lightbox = on;
  lbBtn.setAttribute("aria-pressed", String(on));
  localStorage.setItem("kd-lightbox", on ? "1" : "0");
}
setLightbox(lightbox);
document.querySelector(".tools")?.addEventListener("click", (e) => {
  const act = /** @type {HTMLElement} */ (e.target).closest("button")?.dataset.act;
  if (act === "in") step(1);
  else if (act === "out") step(-1);
  else if (act === "fit") fitAll();
  else if (act === "one") actual();
  else if (act === "lb") setLightbox(!lightbox);
});
document.addEventListener("keydown", (e) => {
  const t = /** @type {HTMLElement} */ (e.target);
  if (t.closest("input, textarea, select, dialog") || e.ctrlKey || e.metaKey || e.altKey) return;
  const d = e.shiftKey ? 300 : 60;
  const keys = {
    "+": () => step(1), "=": () => step(1), "-": () => step(-1), "_": () => step(-1), "0": fitAll, "1": actual,
    ArrowLeft: () => { view = { ...view, x: view.x + d }; apply(true); }, ArrowRight: () => { view = { ...view, x: view.x - d }; apply(true); },
    ArrowUp: () => { view = { ...view, y: view.y + d }; apply(true); }, ArrowDown: () => { view = { ...view, y: view.y - d }; apply(true); },
    PageUp: () => jump(order[Math.max(0, active - 1)] ?? ""), PageDown: () => jump(order[Math.min(order.length - 1, active + 1)] ?? ""),
  };
  if (e.key === " " && !t.closest("button, a")) { space = true; stage.classList.add("panning"); e.preventDefault(); return; }
  const fn = keys[e.key];
  if (fn) { e.preventDefault(); fn(); }
});
document.addEventListener("keyup", (e) => { if (e.key === " ") { space = false; if (!pointers.size) stage.classList.remove("panning"); } });

// ---- Lightbox ----
/** Opens a picture full width (a tap on it switches to its real size). */
function openPicture(src) {
  if (!src) return;
  lbImg.classList.remove("natural");
  lbImg.src = src;
  lb.showModal();
  lb.scrollTop = 0;
}
lb.addEventListener("click", (e) => {
  if (e.target === lbImg) lbImg.classList.toggle("natural");
  else lb.close();
});

// ---- Start ----
for (const t of tabs) t.addEventListener("click", (e) => {
  e.preventDefault();
  history.replaceState(null, "", t.getAttribute("href"));
  jump(/** @type {string} */ (t.dataset.cat));
});
window.addEventListener("hashchange", route);
let resizeTimer = 0;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { cull(); apply(); }, 150); });
loadIndex().then((index) => {
  for (const c of index.cats) cats.set(c.slug, c);
  runFilter();
  measure();
  // No auto-zoom on load: the kept view, else the first rows fitted to the screen (a link to a row or board glides there).
  const k = kept && [kept.x, kept.y, kept.s].every(Number.isFinite) && kept.s > 0 ? kept : undefined;
  view = k ?? rowView(lay, 0, stageSize(), 24, 0.5, LABEL_TOP);
  apply();
  updateEmpty();
  route();
}, () => {
  empty.textContent = empty.dataset.fail ?? "";
  empty.hidden = false;
});
