// Layer groups (Photoshop's folders / Affinity's groups) for the picture editor: pure helpers, no page access, tested on
// their own (packages/core/src/image-groups.test.ts).
//
// The model stays flat. `doc.layers` is still one array (bottom first); a layer that sits in a folder carries `gid`,
// the id of its group, and `doc.groups` holds the folders: { id, name, collapsed, visible, opacity, blend, mask? }.
// The members of a group are always next to each other (see {@link tidy}), so the Layers panel can draw the group's
// row above them, and every old function that walks `doc.layers` keeps working. A group may sit inside another group
// (`parent` on the group record, up to MAX_DEPTH deep); `gid` is the layer's innermost group.
//
// Drawing order is worked out by {@link plan}: a list of steps the editor turns into canvases.

import { isClipped } from "./adjust.js";

/** The blend modes a layer or group offers (the same list as the Layers tab). */
export const BLENDS = ["source-over", "multiply", "screen", "overlay", "darken", "lighten", "color-dodge", "color-burn", "soft-light", "difference", "color", "luminosity"];

/** A group's blend: "pass" (pass through: the members blend with what is under the group, as if it were not there) or a blend mode. */
export const GROUP_BLENDS = ["pass", ...BLENDS];

/** The longest group name kept. */
const NAME_MAX = 80;
/** The most groups a project file may hold (a file is not trusted). */
export const MAX_GROUPS = 200;
/** How many folders may sit inside one another (Photoshop allows 10). */
export const MAX_DEPTH = 8;

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/**
 * The groups round a group, outermost first, ending with the group itself (empty for no or an unknown group). A file
 * that says two groups are inside each other cannot loop it.
 * @param {{id: number, parent?: number}[]} groups the groups
 * @param {number | undefined | null} gid the group
 * @returns {number[]} the ids
 */
export function pathOf(groups, gid) {
  const path = [];
  for (let g = groups.find((x) => x.id === gid); g && !path.includes(g.id); g = groups.find((x) => x.id === g.parent)) path.unshift(g.id);
  return path;
}

/**
 * A new, empty group record.
 * @param {{id: number}[]} groups the groups so far (the id is one more than the largest)
 * @param {string} name the group's name
 * @returns {{id: number, name: string, collapsed: boolean, visible: boolean, opacity: number, blend: string}} the group
 */
export function makeGroup(groups, name) {
  const id = groups.reduce((m, g) => Math.max(m, g.id), 0) + 1;
  return { id, name: String(name).slice(0, NAME_MAX), collapsed: false, visible: true, opacity: 1, blend: "pass" };
}

/**
 * Groups from an untrusted source (a project file): only plain, known values come through, ids are unique whole numbers.
 * @param {unknown} raw whatever the file held
 * @returns {{id: number, name: string, collapsed: boolean, visible: boolean, opacity: number, blend: string, parent?: number}[]} clean groups (the mask is not here: the page reads it)
 */
export function cleanGroups(raw) {
  if (!Array.isArray(raw)) return [];
  const seen = new Set();
  const out = [];
  for (const g of raw.slice(0, MAX_GROUPS)) {
    if (!g || typeof g !== "object") continue;
    const id = Number(g.id);
    if (!Number.isInteger(id) || id < 1 || seen.has(id)) continue;
    seen.add(id);
    const op = Number(g.opacity);
    out.push({
      id,
      name: typeof g.name === "string" && g.name.trim() ? g.name.slice(0, NAME_MAX) : `Group ${id}`,
      collapsed: g.collapsed === true,
      visible: g.visible !== false,
      opacity: Number.isFinite(op) ? clamp(op, 0, 1) : 1,
      blend: GROUP_BLENDS.includes(g.blend) ? g.blend : "pass",
      ...(Number.isInteger(g.parent) ? { parent: g.parent } : {}),
    });
  }
  freeBadParents(out);
  return out;
}

/** Takes a group out of its parent when the parent is unknown, is the group itself, loops back or is too deep. */
function freeBadParents(groups) {
  for (const g of groups) {
    if (g.parent === undefined) continue;
    const up = pathOf(groups, g.parent);
    if (!up.length || up.includes(g.id) || up.length >= MAX_DEPTH) delete g.parent;
  }
}

/**
 * Puts every group's members side by side (the groups inside it too), drops groups with no layer anywhere inside, forgets
 * a `gid` or `parent` that names no group, and frees a clipped layer that has nothing under it in its own list (the first
 * layer of a group cannot be clipped). A group sits where its topmost member was. Layers are mutated only to clear
 * `gid` / clip flags; the array is new.
 * @template {{gid?: number, clip?: boolean, adj?: {clip?: boolean}}} L
 * @param {L[]} layers the stack, bottom first
 * @param {{id: number, parent?: number}[]} groups the groups
 * @returns {{layers: L[], groups: {id: number}[], order: number[]}} the new stack, the groups that still have members, and for each new place the old place
 */
export function tidy(layers, groups) {
  const known = new Set(groups.map((g) => g.id));
  for (const l of layers) if (l.gid !== undefined && !known.has(l.gid)) delete l.gid;
  freeBadParents(groups);
  const paths = layers.map((l) => pathOf(groups, l.gid));
  const order = [];
  const arrange = (places, depth) => {
    const top = new Map(); // group id -> its topmost member among `places`
    for (const i of places) if (paths[i][depth] !== undefined) top.set(paths[i][depth], i);
    for (const i of places) {
      const g = paths[i][depth];
      if (g === undefined) order.push(i);
      else if (top.get(g) === i) arrange(places.filter((j) => paths[j][depth] === g), depth + 1);
    }
  };
  arrange(layers.map((_, i) => i), 0);
  const out = order.map((i) => layers[i]);
  freeOrphanClips(out);
  const used = new Set(paths.flat());
  return { layers: out, groups: groups.filter((g) => used.has(g.id)), order };
}

/** Clears the clip flag of a layer that is the first of its list (the bottom of the picture, or the bottom of a group). */
function freeOrphanClips(layers) {
  const seenIn = new Set(); // list keys (a group id, or "top") that already have a layer under
  for (const l of layers) {
    const key = l.gid ?? "top";
    if (!seenIn.has(key)) {
      seenIn.add(key);
      if (l.adj?.clip) delete l.adj.clip;
      if (l.clip) delete l.clip;
    }
  }
}

/**
 * Moves one layer to a new place and into a group or out of every group (the one move behind dragging a row in or out of a
 * folder, the "move to" list and Group / Ungroup).
 * @template {{gid?: number}} L
 * @param {L[]} layers the stack, bottom first
 * @param {{id: number}[]} groups the groups
 * @param {number} from the layer's place
 * @param {number} to the place it takes in the stack once it has been lifted out (0 = the bottom)
 * @param {number | null} gid the group it joins, or null for none
 * @returns {{layers: L[], groups: {id: number}[], index: number}} the new stack and where the layer is now
 */
export function moveLayer(layers, groups, from, to, gid) {
  const next = layers.slice();
  const [l] = next.splice(from, 1);
  if (!l) return { layers, groups, index: from };
  if (gid === null || gid === undefined) delete l.gid; else l.gid = gid;
  next.splice(clamp(to, 0, next.length), 0, l);
  const t = tidy(next, groups);
  return { layers: t.layers, groups: t.groups, index: t.layers.indexOf(l) };
}

/**
 * Where a layer goes when it is dropped on a row of the panel.
 * @template {{gid?: number}} L
 * @param {L[]} layers the stack
 * @param {number} from the dragged layer's place
 * @param {{kind: "layer", index: number, above: boolean} | {kind: "group", gid: number}} target the row it was dropped on: above / below a layer, or on a group's own row (joins it at the top)
 * @param {{id: number, parent?: number}[]} [groups] the groups (needed when groups sit inside one another)
 * @returns {{to: number, gid: number | null}} the arguments for {@link moveLayer}
 */
export function dropPlace(layers, from, target, groups = []) {
  if (target.kind === "group") {
    const members = membersOf(layers, target.gid, groups).filter((i) => i !== from);
    const base = members.length ? members[members.length - 1] + 1 : layers.length;
    return { to: base - (from < base ? 1 : 0), gid: target.gid };
  }
  const t = layers[target.index];
  const slot = target.index + (target.above ? 1 : 0);
  return { to: slot - (from < slot ? 1 : 0), gid: t && t.gid !== undefined ? t.gid : null };
}

/**
 * Where a layer goes when it is taken out of every group: just above the outermost group it was in.
 * @param {{gid?: number}[]} layers the stack
 * @param {{id: number, parent?: number}[]} groups the groups
 * @param {number} from the layer's place
 * @returns {{to: number, gid: null}} the arguments for {@link moveLayer}
 */
export function leavePlace(layers, groups, from) {
  const outer = pathOf(groups, layers[from]?.gid)[0];
  if (outer === undefined) return { to: from, gid: null };
  return { to: membersOf(layers, outer, groups).at(-1), gid: null };
}

/**
 * The places of a group's members, bottom first; with `groups`, the layers of the groups inside it too.
 * @param {{gid?: number}[]} layers the stack
 * @param {number} gid the group
 * @param {{id: number, parent?: number}[]} [groups] the groups
 * @returns {number[]} the places
 */
export function membersOf(layers, gid, groups = []) {
  const out = [];
  layers.forEach((l, i) => { if (l.gid !== undefined && (l.gid === gid || pathOf(groups, l.gid).includes(gid))) out.push(i); });
  return out;
}

/**
 * Puts the layers at `places` into one new group (Photoshop's Ctrl+G); they gather where the topmost of them is. The new
 * group sits inside the group the topmost of them was in.
 * @template {{gid?: number}} L
 * @param {L[]} layers the stack
 * @param {{id: number, parent?: number}[]} groups the groups so far
 * @param {number[]} places the layers to group
 * @param {string} name the new group's name
 * @returns {{layers: L[], groups: any[], group: any | null, order: number[]}} the new state; `group` is null when there was nothing to group (or it would be too deep)
 */
export function groupLayers(layers, groups, places, name) {
  const picked = [...new Set(places)].filter((i) => layers[i]).sort((a, b) => a - b);
  const parent = picked.length ? layers[picked[picked.length - 1]].gid : undefined;
  if (!picked.length || pathOf(groups, parent).length >= MAX_DEPTH) return { layers, groups, group: null, order: layers.map((_, i) => i) };
  const group = { ...makeGroup(groups, name), ...(parent !== undefined ? { parent } : {}) };
  for (const i of picked) layers[i].gid = group.id;
  const t = tidy(layers, [...groups, group]);
  return { layers: t.layers, groups: t.groups, group, order: t.order };
}

/** How many levels of groups a group holds, itself included. */
function heightOf(groups, gid) {
  return groups.reduce((h, g) => { const p = pathOf(groups, g.id), at = p.indexOf(gid); return at < 0 ? h : Math.max(h, p.length - at); }, 1);
}

/**
 * Puts a group inside a new group (Ctrl+G on a folder).
 * @template {{gid?: number}} L
 * @param {L[]} layers the stack
 * @param {{id: number, parent?: number}[]} groups the groups
 * @param {number} gid the group to wrap
 * @param {string} name the new group's name
 * @returns {{layers: L[], groups: any[], group: any | null}} the new state; `group` is null when it would be too deep
 */
export function wrapGroup(layers, groups, gid, name) {
  const g = groups.find((x) => x.id === gid);
  if (!g || pathOf(groups, gid).length - 1 + heightOf(groups, gid) >= MAX_DEPTH) return { layers, groups, group: null };
  const group = { ...makeGroup(groups, name), ...(g.parent !== undefined ? { parent: g.parent } : {}) };
  g.parent = group.id;
  const t = tidy(layers, [...groups, group]);
  return { layers: t.layers, groups: t.groups, group };
}

/**
 * Whether group `gid` may move into group `parent`: not into itself or a group inside it, and not too deep.
 * @param {{id: number, parent?: number}[]} groups the groups
 * @param {number} gid the group to move
 * @param {number} parent where to
 * @returns {boolean} true when it may
 */
export function canNest(groups, gid, parent) {
  const up = pathOf(groups, parent);
  return up.length > 0 && !up.includes(gid) && up.length + heightOf(groups, gid) <= MAX_DEPTH;
}

/**
 * Moves a whole group into another group (at its top) or out to the loose layers (just above its outermost group).
 * @template {{gid?: number}} L
 * @param {L[]} layers the stack
 * @param {{id: number, parent?: number}[]} groups the groups
 * @param {number} gid the group to move
 * @param {number | null} parent its new parent, or null for none
 * @returns {{layers: L[], groups: any[], moved: boolean}} the new state
 */
export function moveIntoGroup(layers, groups, gid, parent) {
  const g = groups.find((x) => x.id === gid);
  if (!g || (g.parent ?? null) === parent || (parent !== null && !canNest(groups, gid, parent))) return { layers, groups, moved: false };
  const mine = membersOf(layers, gid, groups);
  const anchor = parent ?? pathOf(groups, gid)[0];
  const block = mine.map((i) => layers[i]);
  const rest = layers.filter((_, i) => !mine.includes(i));
  const near = membersOf(rest, anchor, groups);
  // With nothing left to stand on (the group was all there was in it) the block stays where it was.
  rest.splice(near.length ? near[near.length - 1] + 1 : mine[0], 0, ...block);
  if (parent === null) delete g.parent; else g.parent = parent;
  const t = tidy(rest, groups);
  return { layers: t.layers, groups: t.groups, moved: true };
}

/**
 * Takes a group apart (Photoshop's Ctrl+Shift+G): its members and inner groups stay where they are, one level up.
 * @template {{gid?: number}} L
 * @param {L[]} layers the stack
 * @param {{id: number, parent?: number}[]} groups the groups
 * @param {number} gid the group to remove
 * @returns {{layers: L[], groups: {id: number}[], order: number[]}} the new state
 */
export function ungroup(layers, groups, gid) {
  const parent = groups.find((g) => g.id === gid)?.parent;
  for (const l of layers) {
    if (l.gid !== gid) continue;
    if (parent === undefined) delete l.gid; else l.gid = parent;
  }
  for (const g of groups) {
    if (g.parent !== gid) continue;
    if (parent === undefined) delete g.parent; else g.parent = parent;
  }
  return tidy(layers, groups.filter((g) => g.id !== gid));
}

/**
 * Deletes a group with everything in it.
 * @template {{gid?: number}} L
 * @param {L[]} layers the stack
 * @param {{id: number, parent?: number}[]} groups the groups
 * @param {number} gid the group to delete
 * @returns {{layers: L[], groups: {id: number}[]}} what is left
 */
export function removeGroup(layers, groups, gid) {
  const mine = membersOf(layers, gid, groups);
  const t = tidy(layers.filter((_, i) => !mine.includes(i)), groups.filter((g) => !pathOf(groups, g.id).includes(gid)));
  return { layers: t.layers, groups: t.groups };
}

/**
 * Where a dragged folder row is dropped: on a group's row = into that group; above or below a layer row = the whole
 * folder (with what is in it) goes there, into that layer's group. Dropped on itself or something inside it, too deep, or
 * nowhere new: nothing changes.
 * @template {{gid?: number}} L
 * @param {L[]} layers the stack, bottom first
 * @param {{id: number, parent?: number}[]} groups the groups
 * @param {number} gid the dragged group
 * @param {{kind: "layer", index: number, above: boolean} | {kind: "group", gid: number}} target the row it was dropped on
 * @returns {{layers: L[], groups: any[], moved: boolean}} the new state
 */
export function dropGroup(layers, groups, gid, target) {
  const no = { layers, groups, moved: false };
  if (target.kind === "group") return target.gid === gid ? no : moveIntoGroup(layers, groups, gid, target.gid);
  const at = layers[target.index], g = groups.find((x) => x.id === gid);
  if (!g || !at) return no;
  const mine = membersOf(layers, gid, groups);
  if (mine.includes(target.index)) return no;
  const parent = at.gid ?? null;
  if (parent !== (g.parent ?? null) && parent !== null && !canNest(groups, gid, parent)) return no;
  const block = mine.map((i) => layers[i]), rest = layers.filter((_, i) => !mine.includes(i));
  rest.splice(rest.indexOf(at) + (target.above ? 1 : 0), 0, ...block);
  if (parent === (g.parent ?? null) && rest.every((l, i) => l === layers[i])) return no;
  if (parent === null) delete g.parent; else g.parent = parent;
  const t = tidy(rest, groups);
  return { layers: t.layers, groups: t.groups, moved: true };
}

/**
 * The rows the Layers panel draws, top first: a group's row, then what is in it unless it is collapsed. `depth` is how
 * many groups are round the row.
 * @param {{gid?: number}[]} layers the stack
 * @param {{id: number, collapsed: boolean, parent?: number}[]} groups the groups
 * @returns {({kind: "group", group: any, count: number, depth: number} | {kind: "layer", index: number, gid: number | null, depth: number})[]} the rows
 */
export function rowsOf(layers, groups) {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const rows = [];
  const done = new Set();
  for (let i = layers.length - 1; i >= 0; i--) {
    const path = pathOf(groups, layers[i].gid);
    let hidden = false;
    path.forEach((id, depth) => {
      if (hidden) return;
      const g = byId.get(id);
      if (!done.has(id)) {
        done.add(id);
        rows.push({ kind: "group", group: g, count: membersOf(layers, id, groups).length, depth });
      }
      hidden = g.collapsed;
    });
    if (!hidden) rows.push({ kind: "layer", index: i, gid: path.at(-1) ?? null, depth: path.length });
  }
  return rows;
}

/**
 * The picked layer's place is hidden inside collapsed groups: the panel opens them so the layer shows.
 * @param {{gid?: number}[]} layers the stack
 * @param {{id: number, collapsed: boolean, parent?: number}[]} groups the groups
 * @param {number} i the layer
 * @returns {boolean} true when a group was opened
 */
export function revealLayer(layers, groups, i) {
  let opened = false;
  for (const id of pathOf(groups, layers[i]?.gid)) {
    const g = groups.find((x) => x.id === id);
    if (g.collapsed) { g.collapsed = false; opened = true; }
  }
  return opened;
}

/**
 * The layer under `i` that a clipped layer `i` is clipped to, looking only inside its own list (its group, or the layers
 * outside every group), so a clip never reaches across a folder's edge.
 * @param {{gid?: number, clip?: boolean, adj?: {clip?: boolean}}[]} layers the stack
 * @param {number} i the clipped layer
 * @returns {number} the base's place, or -1 (not clipped / nothing under it in its list)
 */
export function clipBaseIn(layers, i) {
  if (!isClipped(layers[i])) return -1;
  const key = layers[i].gid ?? null;
  for (let j = i - 1; j >= 0; j--) {
    if ((layers[j].gid ?? null) !== key) continue;
    if (!isClipped(layers[j])) return j;
  }
  return -1;
}

/**
 * Whether a group is drawn on its own (its members first become one picture, then that picture is blended): it has a blend
 * other than pass-through, a mask, or less than full opacity. A plain pass-through group is only a folder.
 * @param {{blend: string, opacity: number, mask?: unknown}} g the group
 * @returns {boolean} true for an isolated group
 */
export function isIsolated(g) {
  return g.blend !== "pass" || g.opacity < 1 || !!g.mask;
}

/**
 * The drawing steps for a stack, bottom first. Hidden layers, hidden groups and (unless `guides`) guide layers are left out;
 * a clipped layer whose base is left out goes too. Three kinds of step:
 * - `{t: "layer", i}`: draw layer `i` as it is.
 * - `{t: "run", i, clipped}`: layer `i` has clipped layers above it and its own opacity or blend is not the plain one: the
 *   base and its clipped layers are drawn into one picture (the base at full opacity, normal), which then takes the base's
 *   opacity and blend, as in Photoshop.
 * - `{t: "group", group, items}`: an isolated group: `items` (a plan too) become one picture, drawn with the group's
 *   opacity, blend and mask. A pass-through group has no step of its own: its members are in the list, in place.
 * @param {{gid?: number, visible: boolean, guide?: boolean, opacity: number, blend: string, clip?: boolean, adj?: {clip?: boolean}}[]} layers the stack, bottom first
 * @param {{id: number, visible: boolean, opacity: number, blend: string, mask?: unknown}[]} groups the groups
 * @param {boolean} [guides] keep guide layers (a model's UV layout, shown while painting only)
 * @returns {any[]} the steps
 */
export function plan(layers, groups, guides = false) {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const paths = layers.map((l) => pathOf(groups, l.gid));
  // What stands directly in one list, bottom first: `{i}` (a layer) or `{g, places}` (a group's place and its layers).
  const entries = (places, depth) => {
    const out = [];
    const seen = new Set();
    for (const i of places) {
      const id = paths[i][depth];
      if (id === undefined) out.push({ i });
      else if (!seen.has(id)) { seen.add(id); out.push({ g: byId.get(id), places: places.filter((j) => paths[j][depth] === id), depth: depth + 1 }); }
    }
    return out;
  };
  return planList(layers, entries(layers.map((_, i) => i), 0), entries, guides);
}

/** One level of {@link plan}. */
function planList(layers, level, entries, guides) {
  // A pass-through group is only a folder: its members stand in its place, so clipping and blending carry on through it.
  const flat = [];
  const open = (list) => {
    for (const e of list) {
      if (e.g && !isIsolated(e.g)) {
        if (e.g.visible) open(entries(e.places, e.depth));
      } else flat.push(e);
    }
  };
  open(level);
  const out = [];
  let baseGone = false; // the last unclipped layer was left out: layers clipped to it go too
  for (let k = 0; k < flat.length; k++) {
    const e = flat[k];
    if (e.g) {
      baseGone = false;
      if (!e.g.visible) continue;
      const items = planList(layers, entries(e.places, e.depth), entries, guides);
      if (items.length) out.push({ t: "group", group: e.g, items });
      continue;
    }
    const l = layers[e.i];
    const clipped = isClipped(l);
    const shown = l.visible && (!l.guide || guides);
    if (clipped && baseGone) continue;
    if (!clipped) baseGone = !shown;
    if (!shown) continue;
    if (!clipped && !l.adj && (l.opacity < 1 || l.blend !== "source-over")) {
      const run = [];
      let n = k + 1;
      for (; n < flat.length && flat[n].i !== undefined && isClipped(layers[flat[n].i]); n++) {
        const c = layers[flat[n].i];
        if (c.visible && (!c.guide || guides)) run.push(flat[n].i);
      }
      if (run.length) { out.push({ t: "run", i: e.i, clipped: run }); k = n - 1; continue; }
    }
    out.push({ t: "layer", i: e.i });
  }
  return out;
}

/**
 * Whether the layer at `i` has another layer under it in its own list (its group, or the loose layers): what a clip needs.
 * @param {{gid?: number}[]} layers the stack
 * @param {number} i the layer
 * @returns {boolean} true when it can be clipped
 */
export function hasBelowInList(layers, i) {
  const key = layers[i]?.gid ?? null;
  for (let j = i - 1; j >= 0; j--) if ((layers[j].gid ?? null) === key) return true;
  return false;
}

/**
 * Moves a whole group one step up or down among what stands beside it: past a layer or a whole group of the same list
 * (it never leaves the group it is in).
 * @template {{gid?: number}} L
 * @param {L[]} layers the stack, bottom first
 * @param {{id: number, parent?: number}[]} groups the groups
 * @param {number} gid the group to move
 * @param {1 | -1} dir 1 = up (towards the top of the picture), -1 = down
 * @returns {{layers: L[], groups: {id: number}[], moved: boolean}} the new stack; `moved` is false at the end of the list
 */
export function moveBlock(layers, groups, gid, dir) {
  const mine = membersOf(layers, gid, groups);
  if (!mine.length) return { layers, groups, moved: false };
  const edge = dir > 0 ? mine[mine.length - 1] + 1 : mine[0] - 1;
  if (edge < 0 || edge >= layers.length) return { layers, groups, moved: false };
  const parent = groups.find((g) => g.id === gid)?.parent;
  const path = pathOf(groups, layers[edge].gid);
  if (parent !== undefined && !path.includes(parent)) return { layers, groups, moved: false };
  const other = path[parent === undefined ? 0 : path.indexOf(parent) + 1];
  const neighbour = other === undefined ? [edge] : membersOf(layers, other, groups);
  const block = mine.map((i) => layers[i]);
  const rest = layers.filter((_, i) => !mine.includes(i));
  const nb = neighbour.map((i) => layers[i]);
  const at = dir > 0 ? rest.indexOf(nb[nb.length - 1]) + 1 : rest.indexOf(nb[0]);
  rest.splice(at, 0, ...block);
  const t = tidy(rest, groups);
  return { layers: t.layers, groups: t.groups, moved: true };
}
