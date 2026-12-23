// A `data:` URL (what KesherAI hands a plugin page: a drawn picture, a generated one) as a Blob, decoded here:
// plugin pages are served with `connect-src 'none'`, so `fetch()` refuses data: and blob: addresses.
/* global atob, Blob, TextEncoder */
// The video editor and the 3D editor each have their own copy of this file.

/**
 * Decodes a `data:` URL without a network call.
 *
 * @param url - `data:<type>[;base64],<body>`.
 * @returns The bytes, typed as the URL says.
 */
export function dataUrlBlob(url) {
  const s = String(url ?? "");
  const m = /^data:([^,;]*)((?:;[^,;]*)*?)(;base64)?,/.exec(s);
  if (!m) throw new Error("Not a data: URL.");
  const body = s.slice(m[0].length);
  const bytes = m[3] ? Uint8Array.from(atob(body), (c) => c.charCodeAt(0)) : new TextEncoder().encode(decodeURIComponent(body));
  return new Blob([bytes], { type: m[1] || "application/octet-stream" });
}
