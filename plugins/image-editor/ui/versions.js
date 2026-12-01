// "Three versions to pick" (Photoshop's Generative Fill gives three, you step through them with ‹ 1/3 ›).
// Pure helpers, no page access, so they are tested on their own (packages/core/src/image-versions.test.ts).

/** How many versions one repaint makes. Three, as Photoshop; the local model paints them one after another. */
export const VERSION_COUNT = 3;

/**
 * Seeds for the versions: different from each other (so the pictures differ) and the same for the same base
 * (so "Again" with a new base gives new ones, and a test can predict them).
 * @param {number} base any integer
 * @param {number} [count]
 * @returns {number[]}
 */
export function versionSeeds(base, count = VERSION_COUNT) {
  const n = Math.max(1, Math.min(8, Math.floor(count) || 1));
  const b = Math.abs(Math.floor(base) || 0) % 1_000_000;
  return Array.from({ length: n }, (_, i) => b + i * 7919);
}

/**
 * The next index when stepping through versions, wrapping around at both ends.
 * @param {number} index current (0-based)
 * @param {number} count how many versions there are
 * @param {1|-1} dir
 */
export function stepVersion(index, count, dir) {
  if (!(count > 0)) return 0;
  return (((index + dir) % count) + count) % count;
}

/** The label between the arrows: "1/3" (1-based). */
export const versionLabel = (index, count) => `${index + 1}/${count}`;
