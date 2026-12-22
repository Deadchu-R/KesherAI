/**
 * The in-page visibility probe (research topic 2, "grounding-probe.js"): runs inside the page and finds the controls
 * a person cannot click now because something else covers them (a modal, a cookie banner, a sticky header).
 * `CdpPage.snapshot` fuses it with Chromium's accessibility tree: the tree gives roles and names, the probe drops
 * covered controls, so the model only gets refs it can really click.
 *
 * Kept as one plain-JS expression (no imports) so the same source can run in Electron's `webContents`, the Chrome
 * extension and, later, the phone's WebViews.
 */

/** Most controls checked per page: a huge page is still answered fast. */
export const PROBE_LIMIT = 3000;

/**
 * The probe: an expression whose value is an array of the covered controls (DOM elements, open shadow roots too).
 * A control counts as covered when it is inside the visible area and the element at its middle is neither it, inside
 * it, nor around it (a label or wrapper). Controls outside the visible area are kept: clicking scrolls them in.
 */
export const GROUNDING_PROBE = `(() => {
  const SEL = 'a[href],button,input,select,textarea,summary,[role],[tabindex],[contenteditable="true"],[onclick]';
  const out = [];
  const vw = innerWidth, vh = innerHeight;
  let seen = 0;
  const walk = (root) => {
    for (const el of root.querySelectorAll(SEL)) {
      if (++seen > ${PROBE_LIMIT}) return;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      const x = r.left + r.width / 2, y = r.top + r.height / 2;
      if (x < 0 || y < 0 || x >= vw || y >= vh) continue;
      const at = (el.getRootNode().elementFromPoint || document.elementFromPoint).call(el.getRootNode(), x, y);
      if (at && at !== el && !el.contains(at) && !at.contains(el)) out.push(el);
    }
    for (const host of root.querySelectorAll('*')) if (host.shadowRoot) walk(host.shadowRoot);
  };
  walk(document);
  return out;
})()`;
