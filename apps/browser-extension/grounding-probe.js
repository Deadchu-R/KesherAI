// Grounding probe: extracts visible interactive elements from a page for model grounding.
//
// Runs INSIDE the page (chrome.scripting.executeScript `func` or the app's browser pane evaluate), so it must stay
// self-contained: no outside variables or helpers, everything defined inside `kesherGroundingProbe`. It only reads the
// page; it never changes it (except transient data-kesher-ref attributes that readPage already sets).
//
// What makes this different from readPage's element list:
//   - Shadow DOM traversal: walks into open shadow roots so controls inside web components are found.
//   - Accessible name: computes the name an AT would announce (aria-labelledby → aria-label → visible text → title →
//     placeholder/name for inputs), instead of innerText alone which misses labelled icons and buttons.
//   - MutationObserver settle: waits up to ~80 ms for in-flight renders (React/Vue hydration, lazy-loaded modals) to
//     finish before scanning, so the snapshot is stable without a fixed sleep.
//   - Occlusion pruning: uses document.elementFromPoint at each candidate's center to drop elements hidden behind a
//     modal overlay, sticky header or other topmost layer. A link under a dialog is not actionable and should not be
//     offered to the model.
//
// Budget: target < 150 ms on real pages. The settle wait is bounded, traversal stops at MAX_CANDIDATES, and
// elementFromPoint is sampled at most once per candidate (the cheap path when nothing overlaps).

/**
 * Extracts visible interactive elements for grounding.
 *
 * @param {{ max?: number, settleMs?: number } | undefined} [opts]
 * @returns {Promise<{ url: string, title: string, candidates: Array<{ ref: number, tag: string, role: string, name: string, rect: { x: number, y: number, w: number, h: number }, href?: string }> }>}
 */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- called by background.js / browser pane evaluate()
function kesherGroundingProbe(opts) {
  const MAX = typeof opts?.max === "number" && opts.max > 0 ? Math.min(opts.max, 600) : 300;
  const SETTLE_MS = typeof opts?.settleMs === "number" && opts.settleMs >= 0 ? Math.min(opts.settleMs, 200) : 80;

  // Interactive selectors we care about. Keep tight: every extra selector costs traversal time.
  const SELECTORS = [
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "textarea",
    "select",
    "[role=button]",
    "[role=link]",
    "[role=checkbox]",
    "[role=radio]",
    "[role=tab]",
    "[role=menuitem]",
    "[role=option]",
    "[role=switch]",
    "[contenteditable=true]",
  ].join(", ");

  // ---- helpers (all local so the function stays self-contained) ----

  /** Visible in the viewport and not display:none/visibility:hidden/zero-size. */
  const isVisible = (el) => {
    if (el.hidden) return false;
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || cs.opacity === "0") return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  /** Walk into open shadow roots; skip closed ones (we cannot see them anyway). */
  const walkShadow = (root, out) => {
    const nodes = root.querySelectorAll(SELECTORS);
    for (const n of nodes) out.push(n);
    // Shadow roots can nest; recurse into any child that hosts its own shadow.
    const hosts = root.querySelectorAll("*");
    for (const h of hosts) {
      if (h.shadowRoot) walkShadow(h.shadowRoot, out);
    }
  };

  /** Collect candidates from the document and every open shadow root, up to MAX. */
  const collectCandidates = () => {
    const out = [];
    const top = document.querySelectorAll(SELECTORS);
    for (const n of top) out.push(n);
    const hosts = document.querySelectorAll("*");
    for (const h of hosts) {
      if (h.shadowRoot) walkShadow(h.shadowRoot, out);
      if (out.length >= MAX * 2) break; // hard cap during traversal
    }
    return out.slice(0, MAX * 2);
  };

  /**
   * Accessible name, roughly following the ACCNAME spec without pulling in a library.
   * Order: aria-labelledby (resolved) → aria-label → visible textContent → title → input value/placeholder/name.
   * Returns "" when nothing meaningful is there; the caller decides whether to keep unnamed controls.
   */
  const accessibleName = (el) => {
    const trim = (s) => (s || "").replace(/\s+/g, " ").trim();
    // aria-labelledby wins: follow ids across the document (shadow boundaries intentionally not crossed here;
    // crossing them needs scoped queries and is rare for labelled controls).
    const labelledBy = el.getAttribute("aria-labelledby");
    if (labelledBy) {
      const parts = labelledBy.split(/\s+/).map((id) => {
        const target = document.getElementById(id);
        return target ? trim(target.textContent) : "";
      }).filter(Boolean);
      if (parts.length) return parts.join(" ").slice(0, 160);
    }
    const ariaLabel = trim(el.getAttribute("aria-label"));
    if (ariaLabel) return ariaLabel.slice(0, 160);
    // Visible text: prefer innerText (respects layout) but fall back to textContent for non-rendered nodes.
    const text = trim(el.innerText || el.textContent || "");
    if (text) return text.slice(0, 160);
    const title = trim(el.getAttribute("title"));
    if (title) return title.slice(0, 160);
    // Inputs: placeholder then name give a usable label when nothing else is present.
    const tag = el.tagName.toLowerCase();
    if (tag === "input" || tag === "textarea" || tag === "select") {
      const ph = trim(el.getAttribute("placeholder"));
      if (ph) return ph.slice(0, 160);
      const nm = trim(el.getAttribute("name") || el.getAttribute("id"));
      if (nm) return nm.slice(0, 160);
    }
    return "";
  };

  /** Role as the model should think of it: explicit role first, then tag-derived default. */
  const roleOf = (el) => {
    const explicit = (el.getAttribute("role") || "").toLowerCase().trim();
    if (explicit) return explicit;
    const tag = el.tagName.toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button") return "button";
    if (tag === "input") {
      const t = (el.getAttribute("type") || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "submit" || t === "reset" || t === "button" || t === "image") return "button";
      return "textbox";
    }
    if (tag === "textarea") return "textbox";
    if (tag === "select") return "combobox";
    return tag;
  };

  /**
   * Occlusion check: is the element's center actually hit-testable? Drops controls hidden behind a modal overlay,
   * sticky header, cookie banner or any other topmost layer. Returns true when the element is the topmost hit at its
   * center, OR when the topmost hit is a descendant of the element (e.g. an icon inside a button).
   */
  const isOccluded = (el, rect) => {
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    // Outside the viewport → not actionable now.
    if (cx < 0 || cy < 0 || cx > window.innerWidth || cy > window.innerHeight) return true;
    const top = document.elementFromPoint(cx, cy);
    if (!top) return true;
    if (top === el) return false;
    if (el.contains(top)) return false;
    // Allow when the top element is visually part of the candidate (a span/icon inside a button). We already checked
    // contains above; also accept when the top's nearest interactive ancestor IS the candidate (covers cases where the
    // inner node is not a descendant due to slotting/shadow).
    let cur = top;
    while (cur && cur !== document.documentElement) {
      if (cur === el) return false;
      cur = cur.parentElement;
    }
    return true;
  };

  // ---- main flow ----

  /** Wait briefly for in-flight renders to settle, bounded by SETTLE_MS. Resolves early when the DOM stops changing. */
  const waitForSettle = () => new Promise((resolve) => {
    if (SETTLE_MS <= 0) { resolve(); return; }
    let lastChange = performance.now();
    let timer = null;
    let observer = null;
    const done = () => {
      if (observer) observer.disconnect();
      if (timer) clearTimeout(timer);
      resolve();
    };
    try {
      observer = new MutationObserver(() => { lastChange = performance.now(); });
      observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    } catch {
      // MutationObserver may fail in unusual contexts; fall through to the timeout-only path.
    }
    const tick = () => {
      const idle = performance.now() - lastChange;
      if (idle >= 40) { done(); return; } // 40 ms quiet ≈ settled
      if (performance.now() - lastChange > SETTLE_MS) { done(); return; }
      timer = setTimeout(tick, 16);
    };
    timer = setTimeout(tick, 16);
  });

  return waitForSettle().then(() => {
    const raw = collectCandidates();
    const seen = new Set();
    const candidates = [];
    let ref = 0;
    for (const el of raw) {
      if (candidates.length >= MAX) break;
      // De-dup across shadow boundaries (same node won't appear twice, but same logical control could if slotted).
      if (seen.has(el)) continue;
      seen.add(el);
      if (!isVisible(el)) continue;
      const rect = el.getBoundingClientRect();
      if (isOccluded(el, rect)) continue;
      const name = accessibleName(el);
      const role = roleOf(el);
      // Skip unnamed decorative controls: they are not useful grounding targets. Buttons/links with no name are kept
      // only when they have an href or a click handler hint (here approximated by having a non-empty role beyond tag).
      if (!name && role === el.tagName.toLowerCase() && el.tagName.toLowerCase() !== "a") continue;
      ref++;
      const entry = {
        ref,
        tag: el.tagName.toLowerCase(),
        role,
        name,
        rect: { x: Math.round(rect.x), y: Math.round(rect.y), w: Math.round(rect.width), h: Math.round(rect.height) },
      };
      if (el.tagName.toLowerCase() === "a" && el.href) entry.href = el.href.slice(0, 200);
      candidates.push(entry);
    }
    return { url: location.href, title: document.title, candidates };
  });
}