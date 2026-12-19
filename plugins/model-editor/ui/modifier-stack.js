// The 3D editor's non-destructive modifier stack as pure logic (no three.js, no DOM): an ordered list of modifiers
// that is edited (add, remove, reorder, toggle), saved and restored, and turned into a plan of copies of the object.
// editor.js draws the plan; the tests (packages/core/src/modifier-stack.test.ts) run the same file.
//
// Boolean (manifold-3d) is not a modifier here: it combines two parts at once (boolean-op.js); mirror, array and
// smooth shading and subdivision (levels of Loop subdivision, rounding the object itself; subdivide.js does the maths
// in the page) are pure JavaScript and need no download.

/** The kinds the stack knows, with the axis-bearing ones marked. */
export const MODIFIER_KINDS = ["mirror", "array", "smooth", "scale", "subdiv", "solidify"];
export const AXES = ["x", "y", "z"];
/** Limits that keep a stack from freezing a phone: an array's count, the stack's length, all copies together. */
export const LIMITS = { count: [2, 50], gap: [-100, 100], factor: [0.01, 100], levels: [1, 3], thickness: [0.001, 0.5], stack: 16, copies: 2000 };

const clamp = (v, [lo, hi], fallback) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback);

/** A new modifier of a kind with its defaults, or null for an unknown kind. */
export function newModifier(kind) {
  if (kind === "mirror") return { kind, on: true, axis: "x" };
  if (kind === "array") return { kind, on: true, axis: "x", count: 3, gap: 0.05 };
  if (kind === "smooth") return { kind, on: true };
  if (kind === "scale") return { kind, on: true, factor: [1, 1, 1] };
  if (kind === "subdiv") return { kind, on: true, levels: 1 };
  // Thickness as a share of the object's size (0.02 = 2%), so it fits a model in any unit; `outward` puts the new skin outside.
  if (kind === "solidify") return { kind, on: true, thickness: 0.02, outward: false };
  return null;
}

/** One modifier from untrusted data (a saved file, a chat tool): only known fields, in range; null when it is no modifier. */
export function cleanModifier(m) {
  if (!m || typeof m !== "object") return null;
  const base = newModifier(m.kind);
  if (!base) return null;
  base.on = m.on !== false;
  if ("axis" in base && AXES.includes(m.axis)) base.axis = m.axis;
  if (base.kind === "array") {
    base.count = Math.round(clamp(Number(m.count), LIMITS.count, base.count));
    base.gap = clamp(Number(m.gap), LIMITS.gap, base.gap);
  }
  if (base.kind === "subdiv") base.levels = Math.round(clamp(Number(m.levels), LIMITS.levels, base.levels));
  if (base.kind === "solidify") {
    base.thickness = clamp(Number(m.thickness), LIMITS.thickness, base.thickness);
    base.outward = m.outward === true;
  }
  if (base.kind === "scale") {
    const f = Array.isArray(m.factor) ? m.factor : [];
    base.factor = AXES.map((_, i) => clamp(Number(f[i]), LIMITS.factor, 1));
  }
  return base;
}

/** Restore a stack from saved data: bad entries are dropped, the length is capped. Never throws. */
export function restoreStack(data) {
  const list = typeof data === "string" ? safeParse(data) : data;
  return Array.isArray(list) ? list.map(cleanModifier).filter(Boolean).slice(0, LIMITS.stack) : [];
}
/** The stack as JSON text (a stable form to keep in a file or a version). */
export const serializeStack = (stack) => JSON.stringify(restoreStack(stack));
function safeParse(text) { try { return JSON.parse(text); } catch { return []; } }

/** New stack with a modifier of `kind` added at the end (the same stack when the kind is unknown or the stack is full). */
export function addModifier(stack, kind) {
  const m = newModifier(kind);
  return m && stack.length < LIMITS.stack ? [...stack, m] : stack;
}
/** New stack without the modifier at `i`. */
export const removeModifier = (stack, i) => stack.filter((_, j) => j !== i);
/** New stack with the modifier at `from` moved to `to` (both clamped; the same stack when nothing moves). */
export function moveModifier(stack, from, to) {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || from >= stack.length) return stack;
  const t = Math.min(stack.length - 1, Math.max(0, to));
  if (t === from) return stack;
  const next = [...stack];
  next.splice(t, 0, next.splice(from, 1)[0]);
  return next;
}
/** New stack with the modifier at `i` turned on or off (`on` omitted: flipped). */
export const toggleModifier = (stack, i, on) => stack.map((m, j) => (j === i ? { ...m, on: on ?? !m.on } : m));
/** New stack with fields of the modifier at `i` changed, through the same cleaning as a restore. */
export const updateModifier = (stack, i, patch) => stack.map((m, j) => (j === i ? (cleanModifier({ ...m, ...patch }) ?? m) : m));

/**
 * What the stack makes from an object of `size` ({x,y,z}): a list of copies, the object itself not included.
 * Each modifier works on everything the ones before it made, in order, as Blender's does; off ones are skipped.
 * A copy is { pos:[x,y,z], scale:[x,y,z] } relative to the object (scale -1 on an axis = mirrored there).
 * A scale modifier multiplies the size and the place of everything before it (the copies and the object itself).
 * `scale` is the object's own scale from the stack ([1,1,1] when none). `smooth` is true when an enabled smooth-shading modifier is present.
 * `subdiv` is the levels of Loop subdivision the object gets (the enabled subdivision modifiers added up, at most LIMITS.levels[1]; 0 when none):
 * it rounds the object itself, so every copy made by the others is rounded too. Copies stop at LIMITS.copies.
 * `solid` is the thickness from the Solidify modifiers ({ share, outward }), or null when there is none.
 */
export function planStack(stack, size) {
  const on = stack.filter((m) => m.on);
  let all = [{ pos: [0, 0, 0], scale: [1, 1, 1] }];
  let self = [1, 1, 1];
  for (const m of on) {
    if (m.kind === "smooth" || m.kind === "subdiv" || m.kind === "solidify") continue;
    if (m.kind === "scale") {
      // Everything made so far grows or shrinks about the object's centre; later modifiers work on the result.
      all = all.map((c) => ({ pos: c.pos.map((v, i) => v * m.factor[i] || 0), scale: c.scale.map((v, i) => v * m.factor[i]) }));
      self = self.map((v, i) => v * m.factor[i]);
      continue;
    }
    const k = AXES.indexOf(m.axis);
    const made = [];
    for (const src of all) {
      if (m.kind === "mirror") {
        // About the object's own centre plane (Blender's Mirror about the origin).
        const c = { pos: [...src.pos], scale: [...src.scale] };
        c.scale[k] *= -1;
        c.pos[k] = 0 - src.pos[k]; // (0 - x keeps a zero from becoming -0)
        made.push(c);
      } else if (m.kind === "array") {
        const step = (Number(size?.[m.axis]) || 0) * self[k] + m.gap; // the object as scaled so far
        for (let i = 1; i < m.count; i++) {
          const c = { pos: [...src.pos], scale: [...src.scale] };
          c.pos[k] = src.pos[k] + i * step;
          made.push(c);
        }
      }
      if (all.length + made.length > LIMITS.copies) break;
    }
    all = [...all, ...made].slice(0, LIMITS.copies);
  }
  return { copies: all.slice(1), scale: self, smooth: on.some((m) => m.kind === "smooth"), subdiv: Math.min(LIMITS.levels[1], on.reduce((n, m) => n + (m.kind === "subdiv" ? m.levels : 0), 0)), solid: solidOf(on) };
}
/**
 * The thickness the object gets from the enabled Solidify modifiers (Blender's Solidify, Max's Shell), or null when
 * there is none: their thicknesses added up (at most LIMITS.thickness[1]) and the last one's side. Like subdivision it
 * works on the object itself (after the rounding), so every copy is thick too.
 */
function solidOf(on) {
  const s = on.filter((m) => m.kind === "solidify");
  if (!s.length) return null;
  return { share: Math.min(LIMITS.thickness[1], s.reduce((t, m) => t + m.thickness, 0)), outward: s[s.length - 1].outward };
}

/**
 * What the page must do to bring a mesh to `want` levels of subdivision (the stack's `subdiv`). `state` is
 * { base: true when the mesh's first, unrounded shape is still kept, levels: how many levels the mesh now has }.
 * Returns null (nothing to do), { from: "base", levels } (round the first shape `levels` times) or
 * { from: "current", levels } (round what is there that many more times: a file that was saved already rounded,
 * whose first shape is gone, can only go further, never back).
 */
export function subdivStep(state, want) {
  const w = Math.min(LIMITS.levels[1], Math.max(0, Math.round(Number(want)) || 0));
  const have = Math.max(0, Math.round(Number(state?.levels)) || 0);
  if (w === have) return null;
  if (state?.base) return { from: "base", levels: w };
  return w > have ? { from: "current", levels: w - have } : null;
}

/** The chat model's messages for "change the stack from words": it answers with the whole new stack as JSON. */
export function modifierChatMessages(stack, words) {
  const system = `You edit a 3D object's modifier stack. Kinds: mirror {axis}, array {axis, count 2-${LIMITS.count[1]}, gap}, scale {factor:[x,y,z], each ${LIMITS.factor[0]}-${LIMITS.factor[1]}}, smooth, subdiv {levels ${LIMITS.levels[0]}-${LIMITS.levels[1]}, rounds the surface}, solidify {thickness ${LIMITS.thickness[0]}-${LIMITS.thickness[1]} as a share of the size, outward true/false}. `
    + `Each has "on" (true/false); they apply in order. Axis is "x", "y" or "z". Answer only JSON: {"stack":[...]} with the whole new stack.`;
  return [{ role: "system", content: system }, { role: "user", content: `Current: ${serializeStack(stack)}\nRequest: ${String(words).slice(0, 500)}` }];
}
/** The new stack from the model's reply (cleaned like any restore), or undefined when the reply holds none. */
export function parseModifierReply(text) {
  const s = String(text ?? "");
  const a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b <= a) return undefined;
  try {
    const j = JSON.parse(s.slice(a, b + 1));
    return Array.isArray(j?.stack) ? restoreStack(j.stack) : undefined;
  } catch { return undefined; }
}
