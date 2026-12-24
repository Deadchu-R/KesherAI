/* global document, localStorage, setTimeout, clearTimeout */
// Shared by the Home and More tabs: small DOM helpers and which saved computer answers.

/** Makes an element with attributes and children (false and undefined children are skipped). */
export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children.filter((c) => c !== false && c !== undefined && c !== null));
  return node;
}

/** The rows that exist. */
export const hmRow = (...rows) => rows.filter(Boolean);

/** The saved computers, in the order index.html keeps them (its `?use=N` counts in this order). */
export const computers = () => {
  try { return JSON.parse(localStorage.getItem("kesherai-computers") || "[]"); } catch { return []; }
};

/**
 * The first of a computer's addresses that answers.
 *
 * @param c - The saved computer (`token`, `links`).
 * @param d - `getJson(url, headers)`.
 * @returns The address, or `null` when none answered within 5 seconds.
 */
export async function probe(c, d) {
  const links = (c.links ?? []).slice(0, 6);
  if (!links.length) return null;
  const headers = { Authorization: `Bearer ${c.token}` };
  const tries = links.map(async (base) => { await d.getJson(`${base}/api/health`, headers); return base; });
  let timer;
  const late = new Promise((r) => { timer = setTimeout(() => r(null), 5000); });
  const got = await Promise.race([Promise.any(tries).catch(() => null), late]);
  clearTimeout(timer);
  return got;
}
