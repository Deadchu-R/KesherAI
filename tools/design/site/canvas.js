// The design document canvas: one zoomable, pannable canvas per category, like a design tool's artboard view.
// Mouse: wheel zooms toward the cursor (Shift+wheel pans), drag pans (left or middle button, Space+drag too).
// Touch: one finger pans, two fingers pinch-zoom. Keys: + − zoom, 0 fit all, 1 for 100%, arrows pan.
// Each category keeps its own view (for this tab, in sessionStorage).
//
// index.html is only the frame. The boards come from a small index (boards-index.json: texts, picture URLs and each
// board's box size), fetched once when the page opens (preloaded by index.html; its URL carries its hash, so the
// browser's cache keeps it until a publish changes it). Board places are worked out from the index (canvas-math.js
// unitLayout / flowLayout), and a board's DOM exists only while it is near the screen (culling), so hundreds of boards
// cost a few dozen elements (2026-12-07: with ~582 boards in the page it barely opened).
// Pictures load only when their artboard is on screen and drawn large enough: first a small WebP, and the full PNG
// only once the board is drawn larger than that and the zoom has rested. A click on an artboard opens its picture
// (the toolbar's ⧉ turns that off); a double click zooms to the board. No frameworks, no external files.
/* global devicePixelRatio, document, window, sessionStorage, localStorage, requestAnimationFrame, setTimeout, clearTimeout, matchMedia, location, history, fetch, URL */
import { clampPan, columnsFor, fitRect, fitWidth, flowLayout, overlaps, pictureFor, pinchView, stepScale, unitLayout, wheelScale, worldView, zoomAt } from "./canvas-math.js";

document.documentElement.classList.add("js");

const stage = /** @type {HTMLElement} */ (document.getElementById("stage"));
const worlds = /** @type {HTMLElement[]} */ ([...document.querySelectorAll(".world")]);
const tabs = /** @type {HTMLAnchorElement[]} */ ([...document.querySelectorAll(".tab")]);
const pct = /** @type {HTMLOutputElement} */ (document.getElementById("pct"));
const pdf = /** @type {HTMLAnchorElement} */ (document.getElementById("pdf"));
const q = /** @type {HTMLInputElement} */ (document.getElementById("q"));
const onlyNew = /** @type {HTMLInputElement} */ (document.getElementById("only-new"));
const empty = /** @type {HTMLElement} */ (document.querySelector(".empty"));
const lb = /** @type {HTMLDialogElement} */ (document.getElementById("lb"));
const lbImg = /** @type {HTMLImageElement} */ (lb.querySelector("img"));
const lbBtn = /** @type {HTMLButtonElement} */ (document.querySelector('[data-act="lb"]'));
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

/**
 * @typedef {{vp:"desktop"|"phone", src:string, th?:string, w?:number, h?:number}} Art
 * @typedef {{id:string, t:string, te:string, r:string, iso?:string, d?:string, n?:1, f?:1, s:string, k:string, w:number, h:number, a:Art[], old?:{id:string,a:Art[]}}} Board
 * @typedef {{slug:string, group:string, pdf?:string, boards:Board[]}} Cat
 * @typedef {{b: Board, el: HTMLElement, x: number, y: number, abs: Array<{img: HTMLImageElement, r: {x:number,y:number,w:number,h:number}}>}} Mounted
 */

/** @type {Map<string, {x:number,y:number,s:number}>} Each category's view. */
const views = new Map(Object.entries(readJson(sessionStorage, "kd-views") ?? {}));
let lightbox = localStorage.getItem("kd-lightbox") !== "0";
/** @type {Map<string, Cat>} The index, per category slug. */
const cats = new Map();
/** @type {Map<string, Board[]>} Each category's boards that pass the search and filter. */
const shown = new Map();
/** @type {HTMLElement | undefined} */
let world;
/** @type {HTMLElement | undefined} The shown world's board area. */
let flow;
/** @type {Array<{x:number,y:number}>} Where each shown board of the shown world sits inside `flow`. */
let places = [];
let flowTop = 0;
let view = { x: 0, y: 0, s: 1 };
let size = { w: 1, h: 1 };
/** @type {Map<string, Mounted>} Boards of the shown world whose DOM is on the canvas now. */
const mounted = new Map();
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
/** The shown category's slug. */
function catOf(w = world) {
  return /** @type {string} */ (w?.dataset.cat ?? "");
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
 * Puts a board on the canvas (reusing its kept element when its content is the same).
 * @param {Board} b The board.
 * @param {{x:number,y:number}} p Its place inside the board area.
 */
function mount(b, p) {
  let u = spare.get(b.id);
  spare.delete(b.id);
  if (!u || u.dataset.k !== b.k) u = buildUnit(b);
  u.style.left = `${p.x}px`;
  u.style.top = `${p.y}px`;
  /** @type {HTMLElement} */ (flow).append(u);
  const box = unitLayout(b);
  const imgs = /** @type {HTMLImageElement[]} */ ([...u.querySelectorAll(".ab img")]);
  mounted.set(b.id, { b, el: u, x: p.x, y: p.y, abs: box.abs.map((r, i) => ({ img: imgs[i], r: { x: p.x + r.x, y: flowTop + p.y + r.y, w: r.w, h: r.h } })) });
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
/** Takes every board of the shown world off the canvas. */
function unmountAll() {
  for (const id of [...mounted.keys()]) unmount(id);
}

/** Room kept above a board for its label (world pixels at 100%, grows as the zoom shrinks it). */
const LABEL_ROOM = 160;
/**
 * Keeps only the boards near the screen on the canvas: those within half a screen are put on, those more than a
 * screen and a half away are taken off (the gap between the two stops a board flickering at the edge).
 */
function cull() {
  if (!world) return;
  const st = stageSize();
  const near = worldView(view, st, Math.max(st.w, st.h) * 0.5);
  const far = worldView(view, st, Math.max(st.w, st.h) * 1.5);
  const list = shown.get(catOf()) ?? [];
  const room = LABEL_ROOM / Math.max(0.05, view.s);
  list.forEach((b, i) => {
    const p = places[i];
    const r = { x: p.x, y: flowTop + p.y - room, w: b.w, h: b.h + room };
    const m = mounted.get(b.id);
    if (m && (m.x !== p.x || m.y !== p.y)) unmount(b.id); // moved by a new layout: put on again at its place
    if (!mounted.has(b.id) && overlaps(r, near)) mount(b, p);
    else if (mounted.has(b.id) && !overlaps(r, far)) unmount(b.id);
  });
}

/** Lays out the shown world (column count from the screen width) from the index; no board's DOM is measured. */
function measure() {
  if (!world || !flow) return;
  const list = shown.get(catOf()) ?? [];
  const keep = new Set(list.map((b) => b.id));
  for (const id of [...mounted.keys()]) if (!keep.has(id)) unmount(id);
  const lay = flowLayout(list, columnsFor(stage.clientWidth));
  places = lay.pos;
  flow.style.width = `${lay.w}px`;
  flow.style.height = `${lay.h}px`;
  flowTop = flow.offsetTop;
  size = { w: world.offsetWidth, h: world.offsetHeight };
}

let frame = 0;
/** Applies the view to the shown world (and the dot grid), then puts on the boards near and loads pictures in sight. */
function apply(animate = false) {
  if (!world) return;
  view = clampPan(view, size, stageSize());
  world.classList.toggle("anim", animate && !reduced.matches);
  world.style.transform = `translate(${view.x}px, ${view.y}px) scale(${view.s})`;
  world.style.setProperty("--inv", String(1 / view.s));
  const dot = 24 * view.s >= 8 ? 24 * view.s : 24 * view.s * Math.ceil(8 / (24 * view.s));
  stage.style.setProperty("--dot", `${dot}px`);
  stage.style.setProperty("--dx", `${view.x % dot}px`);
  stage.style.setProperty("--dy", `${view.y % dot}px`);
  pct.value = `${Math.round(view.s * 100)}%`;
  if (!frame) frame = requestAnimationFrame(() => { frame = 0; cull(); loadVisible(false); });
  clearTimeout(fullTimer);
  fullTimer = setTimeout(() => loadVisible(true), SETTLE_MS);
  saveSoon();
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
/** Keeps the category's view for this browser tab (debounced). */
function saveSoon() {
  if (!world) return;
  views.set(catOf(), view);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => sessionStorage.setItem("kd-views", JSON.stringify(Object.fromEntries(views))), 300);
}

/** Shows one category's canvas with its kept view (the first time: its width fits the screen). */
function show(cat) {
  const next = worlds.find((w) => w.dataset.cat === cat) ?? worlds[0];
  if (!next) return;
  if (world && world !== next) { views.set(catOf(), view); unmountAll(); }
  for (const w of worlds) w.hidden = w !== next;
  world = next;
  flow = /** @type {HTMLElement} */ (next.querySelector(".flow"));
  for (const t of tabs) {
    const on = t.dataset.cat === next.dataset.cat;
    t.classList.toggle("on", on);
    if (on) { t.setAttribute("aria-current", "page"); t.scrollIntoView({ block: "nearest", inline: "nearest" }); } else t.removeAttribute("aria-current");
  }
  pdf.hidden = !next.dataset.pdf;
  if (next.dataset.pdf) pdf.href = next.dataset.pdf;
  measure();
  view = views.get(catOf()) ?? fitWidth(size, stageSize(), 24, 0.5);
  apply();
  updateEmpty();
}

/**
 * Where a board is: its category and its index among the shown boards. An old board of a redesign is found as the
 * board that replaced it (they are shown together).
 * @param {string} id The board id.
 * @returns {{cat: string, i: number} | undefined} Its place, or undefined when no shown board matches.
 */
function findBoard(id) {
  for (const [cat, list] of shown) {
    const i = list.findIndex((b) => b.id === id || b.old?.id === id);
    if (i >= 0) return { cat, i };
  }
  return undefined;
}

/** Zooms to fit one board (and switches to its category; clears the search when it hides the board). */
function focusBoard(id) {
  let at = findBoard(id);
  if (!at && (q.value || onlyNew.checked)) { q.value = ""; onlyNew.checked = false; runFilter(); at = findBoard(id); }
  if (!at) return;
  if (at.cat !== catOf()) show(at.cat);
  const b = /** @type {Board[]} */ (shown.get(at.cat))[at.i];
  const p = places[at.i];
  const label = 140 / Math.max(0.05, view.s); // room for the label above the board
  view = fitRect({ x: p.x, y: flowTop + p.y - label * 0.4, w: b.w, h: b.h + label * 0.4 }, stageSize(), 32, 1);
  apply(true);
}

/** Opens the place a link points to: #c-<category> or #b-<board>. */
function route() {
  const h = decodeURIComponent(location.hash.slice(1));
  if (h.startsWith("b-")) focusBoard(h.slice(2));
  else show(h.startsWith("c-") ? h.slice(2) : catOf() || (worlds[0]?.dataset.cat ?? ""));
}

// ---- Search and the "only newest" filter (across every category; the tabs show their match counts) ----
let filterTimer = 0;
/** Works out which boards match the search and filter, and updates the tab counts. */
function runFilter() {
  const words = q.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const fresh = onlyNew.checked;
  for (const [slug, c] of cats) {
    const list = c.boards.filter((b) => (!fresh || b.f === 1) && words.every((x) => b.s.includes(x)));
    shown.set(slug, list);
    const tab = tabs.find((t) => t.dataset.cat === slug);
    if (tab) { /** @type {HTMLElement} */ (tab.querySelector(".n")).textContent = String(list.length); tab.classList.toggle("none", list.length === 0); }
  }
}
/** Applies the search and filter, then lays out and fits the shown canvas. */
function filter() {
  runFilter();
  measure();
  view = fitWidth(size, stageSize(), 24, 0.5);
  apply(true);
  updateEmpty();
}
/** Shows "No boards match" when the shown canvas is empty. */
function updateEmpty() {
  if (!cats.size) return; // the index is still loading (or failed): keep that message
  empty.textContent = empty.dataset.none ?? "";
  empty.hidden = !world || (shown.get(catOf())?.length ?? 0) > 0;
}
q.addEventListener("input", () => { clearTimeout(filterTimer); filterTimer = setTimeout(filter, 250); });
onlyNew.addEventListener("change", filter);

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
  show(/** @type {string} */ (t.dataset.cat));
});
window.addEventListener("hashchange", route);
let resizeTimer = 0;
window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => { measure(); apply(); }, 150); });
loadIndex().then((index) => {
  for (const c of index.cats) cats.set(c.slug, c);
  runFilter();
  route();
}, () => {
  empty.textContent = empty.dataset.fail ?? "";
  empty.hidden = false;
});
