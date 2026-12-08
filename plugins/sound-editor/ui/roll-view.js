// The piano roll's finger and mouse handling, shared by the editor's roll panel (editor.js) and the chat surface
// (roll.html): a tap on empty grid adds a note, a tap on a note removes it, a drag on a note moves it and a drag on its
// right end changes its length. The maths is in pianoroll.js (tested); this file only turns pointer events into it.
import { TOUCH, cellAt, dragNote, hitNote } from "./pianoroll.js";
import { cleanNotes, toggleNote } from "./synth.js";

/**
 * Makes a roll canvas editable by pointer. A drag that starts on a note never scrolls the page (the roll's own box
 * scrolls from the empty grid), and a scroll that starts on the empty grid never adds a note (the browser cancels the
 * pointer, so only a clean tap counts).
 * @param {HTMLCanvasElement} canvas the roll's canvas
 * @param {{notes: () => object[], set: (notes: object[]) => void, beats: () => number, len: () => number, draw: (active: number) => void}} h
 *   `notes` the current list; `set` receives each finished edit (clean and sorted); `beats` the roll's length;
 *   `len` the length of a new note in beats (also the snap of a drag, up to one beat); `draw` repaints (with the index of the dragged note, or -1)
 * @returns {() => void} a function that removes the listeners
 */
export function attachRollPointer(canvas, h) {
  let drag = null; // { id, x, y, hit, orig, start, list, moved } while a finger or button is down
  const local = (e) => { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const step = () => Math.min(h.len(), 1);
  const down = (e) => {
    if (e.button > 0) return;
    const p = local(e), hit = hitNote(h.notes(), p.x, p.y);
    drag = { id: e.pointerId, x: p.x, y: p.y, hit, orig: hit ? h.notes()[hit.index] : null, start: h.notes(), list: h.notes().slice(), moved: false };
    if (hit) { canvas.setPointerCapture?.(e.pointerId); h.draw(hit.index); }
  };
  const move = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const p = local(e), dx = p.x - drag.x, dy = p.y - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < TOUCH.slopPx) return;
    drag.moved = true;
    if (!drag.hit) return;
    drag.list[drag.hit.index] = dragNote(drag.orig, drag.hit.zone, dx, dy, step());
    h.set(drag.list, false);
    h.draw(drag.hit.index);
  };
  const up = (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag;
    drag = null;
    if (d.hit && d.moved) h.set(cleanNotes(d.list), true);
    else if (d.hit) h.set(h.notes().filter((_, i) => i !== d.hit.index), true);
    else if (!d.moved) {
      const c = cellAt(d.x, d.y, h.beats(), step());
      if (c) h.set(toggleNote(h.notes(), c.beat, c.note, h.len()), true);
    }
    h.draw(-1);
  };
  const cancel = (e) => { if (drag && e.pointerId === drag.id) { const start = drag.start; drag = null; h.set(start, true); h.draw(-1); } };
  // touch-action is read when the finger lands, so a note is claimed here (before the browser decides to scroll).
  const touch = (e) => {
    const t = e.touches[0], r = canvas.getBoundingClientRect();
    if (t && hitNote(h.notes(), t.clientX - r.left, t.clientY - r.top)) e.preventDefault();
  };
  canvas.addEventListener("pointerdown", down);
  canvas.addEventListener("pointermove", move);
  canvas.addEventListener("pointerup", up);
  canvas.addEventListener("pointercancel", cancel);
  canvas.addEventListener("touchstart", touch, { passive: false });
  return () => {
    canvas.removeEventListener("pointerdown", down);
    canvas.removeEventListener("pointermove", move);
    canvas.removeEventListener("pointerup", up);
    canvas.removeEventListener("pointercancel", cancel);
    canvas.removeEventListener("touchstart", touch);
  };
}
