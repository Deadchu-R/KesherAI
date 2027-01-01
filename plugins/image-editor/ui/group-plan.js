// A grouping plan for a future chat grouping tool: pure helpers, no page access, tested on their own
// (plugins/image-editor/ui/group-plan.test.js).
//
// Given a list of layers ({ id, name, bounds, type }), planGroups proposes groups without applying them: it returns a
// plan of { name, members, reason } that layer-groups.js could apply later with groupLayers. Nothing here touches a
// document, and no layer lands in two groups: the first rule that claims a layer wins, in this order:
//   1. a shared name prefix ("hero-1", "hero-2" -> "hero-")
//   2. a shared word in the name ("title main", "title sub" -> "title")
//   3. overlapping or nearby bounds (a gap of at most `near` pixels)
//   4. the same type ("text", "shape" or "picture")
// Layers no rule claims stay in `ungrouped`.

/** The gap in pixels that still counts as "nearby" when no `near` option is given. */
export const NEAR_GAP = 8;
/** The shortest word a name may share to count as a shared word. */
export const MIN_WORD = 3;
/** The layer types a type group is made from. */
export const GROUPABLE_TYPES = ["text", "shape", "picture"];

/**
 * The name's prefix before its first separator ("hero-1" -> "hero", "bg_main" -> "bg"), or null when the name has no
 * separator or the part before it is too short to be a prefix.
 * @param {string} name the layer's name
 * @returns {string | null} the prefix, without the separator
 */
export function namePrefixOf(name) {
  if (typeof name !== "string") return null;
  const at = name.search(/[-_/ ]/);
  if (at < 2) return null;
  const prefix = name.slice(0, at).trim();
  return prefix.length >= 2 ? prefix : null;
}

/**
 * The words of a name, lower-cased and split on anything that is not a letter or a digit ("Hero_1" -> ["hero"]).
 * @param {string} name the layer's name
 * @returns {string[]} the words of at least MIN_WORD letters
 */
export function nameWords(name) {
  if (typeof name !== "string") return [];
  return name.toLowerCase().split(/[^a-z0-9\u0590-\u05ff]+/u).filter((w) => w.length >= MIN_WORD);
}

/**
 * A layer's bounds as { x, y, w, h }, or null when it has none usable (a missing rect, or a zero-size one).
 * @param {{x?: unknown, y?: unknown, w?: unknown, h?: unknown} | null | undefined} bounds the layer's bounds
 * @returns {{x: number, y: number, w: number, h: number} | null} the clean bounds
 */
export function cleanBounds(bounds) {
  if (!bounds || typeof bounds !== "object") return null;
  const { x, y, w, h } = bounds;
  if (![x, y, w, h].every((v) => typeof v === "number" && Number.isFinite(v))) return null;
  return w > 0 && h > 0 ? { x, y, w, h } : null;
}

/**
 * Whether two bounds overlap or sit within `near` pixels of each other (touching counts as overlapping).
 * @param {{x: number, y: number, w: number, h: number}} a the first bounds
 * @param {{x: number, y: number, w: number, h: number}} b the second bounds
 * @param {number} [near] the gap that still counts as nearby
 * @returns {boolean} true when they overlap or are near
 */
export function boundsNear(a, b, near = NEAR_GAP) {
  return a.x - near <= b.x + b.w && b.x - near <= a.x + a.w && a.y - near <= b.y + b.h && b.y - near <= a.y + a.h;
}

/**
 * Proposes groups for a list of layers, without applying them. Each layer is claimed by the first rule that fits it
 * (see the file header), so no layer lands in two groups; layers no rule claims are returned in `ungrouped`.
 * @param {{id: string | number, name?: string, bounds?: {x: number, y: number, w: number, h: number}, type?: string}[]} layers the layers, in any order
 * @param {{near?: number}} [options] `near`: the gap in pixels that still counts as nearby bounds
 * @returns {{groups: {name: string, members: (string | number)[], reason: string}[], ungrouped: (string | number)[]}} the plan
 */
export function planGroups(layers, options = {}) {
  const near = Number.isFinite(options.near) ? Math.max(0, options.near) : NEAR_GAP;
  const usable = (Array.isArray(layers) ? layers : []).filter((l) => l && (typeof l.id === "string" || typeof l.id === "number"));
  const groups = [];
  const claimed = new Set();
  const free = () => usable.filter((l) => !claimed.has(l.id));
  const take = (members, name, reason) => {
    if (members.length < 2) return;
    groups.push({ name, members: members.map((l) => l.id), reason });
    for (const l of members) claimed.add(l.id);
  };

  // 1. A shared name prefix.
  const byPrefix = new Map();
  for (const l of free()) {
    const prefix = namePrefixOf(l.name);
    if (prefix) byPrefix.set(prefix, [...(byPrefix.get(prefix) ?? []), l]);
  }
  for (const [prefix, members] of byPrefix) take(members, prefix, "prefix");

  // 2. A shared word in the name: take the most shared word, then repeat until no word is shared by two free layers.
  for (;;) {
    const counts = new Map();
    for (const l of free()) for (const w of new Set(nameWords(l.name))) counts.set(w, (counts.get(w) ?? 0) + 1);
    const word = [...counts].filter(([, n]) => n >= 2).sort((a, b) => b[1] - a[1] || free().findIndex((l) => nameWords(l.name).includes(a[0])) - free().findIndex((l) => nameWords(l.name).includes(b[0])))[0]?.[0];
    if (!word) break;
    take(free().filter((l) => nameWords(l.name).includes(word)), word, "shared-word");
  }

  // 3. Overlapping or nearby bounds: connected components of the "near" graph.
  const placed = free().filter((l) => cleanBounds(l.bounds));
  const parent = new Map(placed.map((l) => [l, l]));
  const root = (l) => {
    let r = l;
    while (parent.get(r) !== r) r = parent.get(r);
    while (parent.get(l) !== r) { const next = parent.get(l); parent.set(l, r); l = next; }
    return r;
  };
  for (let i = 0; i < placed.length; i++) for (let j = i + 1; j < placed.length; j++) {
    if (boundsNear(cleanBounds(placed[i].bounds), cleanBounds(placed[j].bounds), near)) {
      const ri = root(placed[i]), rj = root(placed[j]);
      if (ri !== rj) parent.set(ri, rj);
    }
  }
  const byRoot = new Map();
  for (const l of placed) byRoot.set(root(l), [...(byRoot.get(root(l)) ?? []), l]);
  for (const members of byRoot.values()) take(members, "Nearby layers", "bounds");

  // 4. The same type.
  const byType = new Map();
  for (const l of free()) {
    if (GROUPABLE_TYPES.includes(l.type)) byType.set(l.type, [...(byType.get(l.type) ?? []), l]);
  }
  for (const [type, members] of byType) take(members, `${type[0].toUpperCase()}${type.slice(1)} layers`, "type");

  return { groups, ungrouped: free().map((l) => l.id) };
}
