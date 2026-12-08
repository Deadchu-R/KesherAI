/* global document -- the selection bar builds its buttons in the page it is given */
// The piano roll's finger and mouse handling, shared by the editor's roll panel (editor.js) and the chat surface
// (roll.html): a tap on empty grid adds a note, a tap on a note removes it, a drag on a note moves it and a drag on its
// right end changes its length. Selecting several notes: drag a rubber band over empty grid with the mouse, or switch
// "Select" on (the phone) and drag or tap; Shift-click adds or removes one note; dragging a selected note moves the whole
// selection; the bar (mountSelectionBar) moves, transposes, duplicates and deletes it. The maths is in pianoroll.js and
// roll-select.js (tested); this file only turns pointer events and buttons into it.
import { ROLL, TOUCH, cellAt, dragNote, hitNote } from "./pianoroll.js";
import { allIndexes, deleteSelection, duplicateSelection, mergeBand, moveSelection, notesInBox, shiftIndexed, toggleIndex, transposeSelection } from "./roll-select.js";
import { cleanNotes, toggleNote } from "./synth.js";

/**
 * The selection the pointer and the bar share: `list` the selected indexes into the notes, `mode` whether "Select" is on.
 * @typedef {{list: number[], mode: boolean}} RollSelection
 */

/**
 * Applies one selection action (the bar's button or a key) to the notes and keeps the selection in step.
 * @param {string} name "all" | "none" | "delete" | "dup" | "left" | "right" | "up" | "down" | "octUp" | "octDown"
 * @param {{notes: () => object[], set: (notes: object[], final?: boolean) => void, len: () => number, draw: (active: number, band?: object | null) => void, selection: RollSelection, changed?: () => void}} h
 */
export function selectionAction(name, h) {
  const sel = h.selection, notes = h.notes(), step = Math.min(h.len(), 1);
  let r = null;
  if (name === "all") sel.list = allIndexes(notes.length);
  else if (name === "none") sel.list = [];
  else if (!sel.list.length) return;
  else if (name === "delete") r = deleteSelection(notes, sel.list);
  else if (name === "dup") r = duplicateSelection(notes, sel.list, step);
  else if (name === "left") r = moveSelection(notes, sel.list, -step, 0, step);
  else if (name === "right") r = moveSelection(notes, sel.list, step, 0, step);
  else if (name === "up") r = transposeSelection(notes, sel.list, 1);
  else if (name === "down") r = transposeSelection(notes, sel.list, -1);
  else if (name === "octUp") r = transposeSelection(notes, sel.list, 12);
  else if (name === "octDown") r = transposeSelection(notes, sel.list, -12);
  if (r) { sel.list = r.sel; h.set(r.notes, true); }
  h.draw(-1);
  h.changed?.();
}

/**
 * Makes a roll canvas editable by pointer. A drag that starts on a note never scrolls the page (the roll's own box
 * scrolls from the empty grid), and a scroll that starts on the empty grid never adds a note (the browser cancels the
 * pointer, so only a clean tap counts). With the mouse a drag on empty grid draws a rubber band; with a finger that needs
 * `selection.mode` (the bar's "Select"), otherwise the finger scrolls.
 * @param {HTMLCanvasElement} canvas the roll's canvas
 * @param {{notes: () => object[], set: (notes: object[], final?: boolean) => void, beats: () => number, len: () => number, draw: (active: number, band?: object | null) => void, selection?: RollSelection, changed?: () => void}} h
 *   `notes` the current list; `set` receives each finished edit (clean and sorted); `beats` the roll's length;
 *   `len` the length of a new note in beats (also the snap of a drag, up to one beat); `draw` repaints (with the index of the dragged
 *   note or -1, and the rubber band being dragged or null); `selection` the shared selection; `changed` is called when it changes
 * @returns {() => void} a function that removes the listeners
 */
export function attachRollPointer(canvas, h) {
  const sel = h.selection ?? { list: [], mode: false };
  const hh = { ...h, selection: sel };
  let drag = null; // { id, x, y, hit, orig, start, list, moved, kind } while a finger or button is down
  const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const step = () => Math.min(h.len(), 1);
  const setSel = (list) => { sel.list = list; h.changed?.(); };
  const down = (e) => {
    if (e.button > 0) return;
    canvas.focus?.({ preventScroll: true });
    const p = local(e), hit = hitNote(h.notes(), p.x, p.y), notes = h.notes();
    drag = { id: e.pointerId, x: p.x, y: p.y, hit, orig: hit ? notes[hit.index] : null, start: notes, list: notes.slice(), moved: false, kind: "edit", base: sel.list, mouse: e.pointerType === "mouse" };
    if (hit && (e.shiftKey || e.ctrlKey || e.metaKey)) { drag.kind = "toggle"; setSel(toggleIndex(sel.list, hit.index)); h.draw(-1); return; }
    if (hit && sel.mode) drag.kind = sel.list.includes(hit.index) ? "group" : "pick";
    else if (hit && hit.zone === "body" && sel.list.length > 1 && sel.list.includes(hit.index)) drag.kind = "group";
    else if (!hit && (drag.mouse || sel.mode)) drag.kind = "band";
    if (hit || drag.kind === "band") canvas.setPointerCapture?.(e.pointerId);
    if (hit) h.draw(hit.index);
  };
  const move = (e) => {
    if (!drag || e.pointerId !== drag.id || drag.kind === "toggle") return;
    const p = local(e), dx = p.x - drag.x, dy = p.y - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < TOUCH.slopPx) return;
    drag.moved = true;
    if (drag.kind === "band") {
      const band = { x0: drag.x, y0: drag.y, x1: p.x, y1: p.y };
      sel.list = mergeBand(drag.base, notesInBox(drag.start, band), e.shiftKey || e.ctrlKey || e.metaKey);
      h.draw(-1, band);
      return;
    }
    if (!drag.hit) return;
    if (drag.kind === "group") {
      drag.list = shiftIndexed(drag.start, sel.list, dx / ROLL.beatPx, -Math.round(dy / ROLL.rowPx), step());
      h.set(drag.list, false);
      h.draw(-1);
      return;
    }
    if (drag.kind === "pick") return; // a finger on a note that is not selected in Select mode: only a tap counts
    drag.list[drag.hit.index] = dragNote(drag.orig, drag.hit.zone, dx, dy, step());
    h.set(drag.list, false);
    h.draw(drag.hit.index);
  };
  const up = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (d.kind === "toggle") return;
    if (d.kind === "band") {
      if (d.moved) { h.changed?.(); h.draw(-1); return; }
      if (sel.mode) { setSel([]); h.draw(-1); return; } // a tap on empty grid in Select mode lets go
      setSel([]);
      const c = cellAt(d.x, d.y, h.beats(), step());
      if (c) h.set(toggleNote(h.notes(), c.beat, c.note, h.len()), true);
      h.draw(-1);
      return;
    }
    if (d.kind === "group" || (d.kind === "pick" && d.moved)) {
      if (d.kind === "group" && d.moved) {
        const dBeats = (local(e).x - d.x) / ROLL.beatPx, dNotes = -Math.round((local(e).y - d.y) / ROLL.rowPx);
        const r = moveSelection(d.start, sel.list, dBeats, dNotes, step());
        sel.list = r.sel;
        h.set(r.notes, true);
      } else if (d.kind === "group") setSel(toggleIndex(sel.list, d.hit.index)); // a tap on a selected note in Select mode takes it out
      h.changed?.();
      h.draw(-1);
      return;
    }
    if (d.kind === "pick") { setSel(toggleIndex(sel.list, d.hit.index)); h.draw(-1); return; }
    // The ordinary single-note edit: it changes the list, so the old indexes no longer mean the same notes.
    if (sel.list.length) setSel([]);
    if (d.hit && d.moved) h.set(cleanNotes(d.list), true);
    else if (d.hit) h.set(h.notes().filter((_, i) => i !== d.hit.index), true);
    else if (!d.moved) {
      const c = cellAt(d.x, d.y, h.beats(), step());
      if (c) h.set(toggleNote(h.notes(), c.beat, c.note, h.len()), true);
    }
    h.draw(-1);
  };
  const cancel = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const start = drag.start, band = drag.kind === "band";
    drag = null;
    if (band) { h.draw(-1); return; }
    h.set(start, true);
    h.draw(-1);
  };
  // touch-action is read when the finger lands, so a note is claimed here (before the browser decides to scroll);
  // in Select mode the empty grid is claimed too, so a finger can draw the band.
  const touch = (e) => {
    const t = e.touches[0], r = canvas.getBoundingClientRect();
    if (t && (sel.mode || hitNote(h.notes(), t.clientX - r.left, t.clientY - r.top))) e.preventDefault();
  };
  const key = (e) => {
    const map = { Delete: "delete", Backspace: "delete", Escape: "none", ArrowLeft: "left", ArrowRight: "right", ArrowUp: e.shiftKey ? "octUp" : "up", ArrowDown: e.shiftKey ? "octDown" : "down" };
    const name = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a" ? "all" : (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "d" ? "dup" : map[e.key];
    if (!name || (!sel.list.length && name !== "all")) return;
    e.preventDefault();
    selectionAction(name, hh);
  };
  canvas.tabIndex = 0;
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", cancel);
  canvas.addEventListener("touchstart", touch, { passive: false });
  canvas.addEventListener("keydown", key);
  return () => {
    canvas.removeEventListener("pointerdown", down);
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerup", up);
    canvas.removeEventListener("pointercancel", cancel);
    canvas.removeEventListener("touchstart", touch);
    canvas.removeEventListener("keydown", key);
  };
}

/**
 * Builds the selection bar (Select switch, All, nudge, transpose, Duplicate, Delete and a count) into `host`. The switch
 * and All always show; the edit buttons show only while something is selected. Rows wrap, so it fits 390 px.
 * @param {HTMLElement} host an empty element (a div) to fill
 * @param {{notes: () => object[], set: (notes: object[], final?: boolean) => void, len: () => number, draw: (active: number, band?: object | null) => void, selection: RollSelection, changed?: () => void}} h
 * @param {(he: string, en: string) => string} L picks the Hebrew or English text
 * @returns {() => void} `refresh`, to call when the selection or the notes changed from outside
 */
export function mountSelectionBar(host, h, L) {
  host.className = "row selBar";
  const sel = h.selection;
  const mk = (name, text, title) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = text; b.title = title; b.setAttribute("aria-label", title); b.dataset.act = name;
    b.onclick = () => selectionAction(name, h);
    host.appendChild(b);
    return b;
  };
  const mode = document.createElement("button");
  mode.type = "button"; mode.textContent = L("☐ בחירה", "☐ Select"); mode.title = L("מצב בחירה: גרור או הקש כדי לסמן כמה תווים", "Select mode: drag or tap to pick several notes");
  mode.onclick = () => { sel.mode = !sel.mode; if (!sel.mode) sel.list = []; h.draw(-1); refresh(); };
  host.appendChild(mode);
  mk("all", L("הכול", "All"), L("בחר את כל התווים", "Select every note"));
  const edit = [
    mk("left", "◀", L("הזז שמאלה", "Move earlier")), mk("right", "▶", L("הזז ימינה", "Move later")),
    mk("down", "−1", L("חצי טון למטה", "Down a semitone")), mk("up", "+1", L("חצי טון למעלה", "Up a semitone")),
    mk("octDown", "−8", L("אוקטבה למטה", "Down an octave")), mk("octUp", "+8", L("אוקטבה למעלה", "Up an octave")),
    mk("dup", L("שכפול", "Duplicate"), L("שכפל את הבחירה אחרי עצמה", "Copy the selection right after itself")),
    mk("delete", L("מחיקה", "Delete"), L("מחק את התווים שנבחרו", "Delete the selected notes")),
  ];
  const info = document.createElement("span");
  info.className = "grow muted small"; info.setAttribute("role", "status");
  host.appendChild(info);
  function refresh() {
    mode.setAttribute("aria-pressed", String(sel.mode));
    mode.textContent = sel.mode ? L("☑ בחירה", "☑ Select") : L("☐ בחירה", "☐ Select");
    for (const b of edit) b.hidden = !sel.list.length;
    info.textContent = sel.list.length ? L(`${sel.list.length} נבחרו`, `${sel.list.length} selected`) : "";
  }
  refresh();
  return refresh;
}
