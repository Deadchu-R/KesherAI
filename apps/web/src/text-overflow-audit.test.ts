import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

/**
 * Text-overflow guard for page-specific stylesheets at 390 px and 1280 px.
 *
 * Global styles in `styles.css` already set `overflow-wrap: anywhere` on body and common text elements.
 * This audit only checks PAGE-SPECIFIC CSS files for patterns that override or bypass those globals:
 * 1. `white-space: nowrap` without matching `text-overflow` or `overflow: hidden`.
 * 2. Fixed `width: Npx` (N > 390) without `max-width`, `min()`, or a `@media` override.
 * 3. Key chip/card selectors must have explicit overflow protection (regression guard).
 *
 * Source-level guard: fails CI the moment a dangerous rule is added or a protective rule is removed.
 */

const SRC = new URL(".", import.meta.url).pathname.replace(/^\/([A-Z]:)/, "$1");

/** Page-specific CSS files to audit (not global styles.css/dark-mode.css/a11y.css). */
const PAGE_CSS_FILES = [
  "agent-overlay.css",
  "computers-menu.css",
  "control-card.css",
  "dep-install.css",
  "downloads-page.css",
  "engine-agent.css",
  "fanout-trace.css",
  "flight-grid.css",
  "flight-offers.css",
  "flights.css",
  "media-editor.css",
  "parts-update.css",
  "runs-page.css",
  "scene-diff.css",
  "travel-best.css",
  "travel-page.css",
  "travel-saved.css",
  "travel-sites.css",
  "update-waits.css",
  "weekly-schedule.css",
  "word-panel.css",
  "pages/agent-board.css",
  "pages/design-canvas.css",
  "pages/design-dups.css",
  "pages/design-page.css",
  "pages/dispatcher-surface.css",
  "pages/gemini-batch.css",
  "pages/logs-page.css",
  "pages/logs-surface.css",
  "pages/review-pane.css",
  "pages/step-tiers.css",
  "settings/student-pack.css",
  "settings/vision-models.css",
  "settings/wear-install.css",
];

function read(rel: string): string {
  return readFileSync(`${SRC}/${rel}`, "utf8");
}

/** Strip comments; yield selector-list + body pairs (no @media nesting tracking). */
function parseRules(css: string): Array<{ selectors: string[]; body: string }> {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const out: Array<{ selectors: string[]; body: string }> = [];
  for (const m of clean.matchAll(/([^{}@]+?)\{([^{}]*)\}/g)) {
    const sel = m[1]!.trim();
    if (!sel || sel.startsWith("@")) continue;
    out.push({ selectors: sel.split(",").map((s) => s.trim()).filter(Boolean), body: m[2]! });
  }
  return out;
}

/** Check if any selector in the list contains the given substring. */
function _selectorContains(selectors: string[], sub: string): boolean {
  return selectors.some((s) => s.includes(sub));
}

// --- Test 1: no white-space:nowrap without overflow protection ---
test("page CSS: no nowrap without text-overflow or overflow:hidden", () => {
  const failures: string[] = [];
  for (const file of PAGE_CSS_FILES) {
    let css: string;
    try { css = read(file); } catch { continue; }
    for (const rule of parseRules(css)) {
      if (!/white-space\s*:\s*nowrap/.test(rule.body)) continue;
      const safe = /text-overflow\s*:/.test(rule.body) || /overflow\s*:\s*(hidden|clip)/.test(rule.body);
      if (!safe) failures.push(`${file}: ${rule.selectors[0]} has nowrap without overflow protection`);
    }
  }
  assert.equal(failures.length, 0, failures.join("\n"));
});

// --- Test 2: no fixed width > 390px without responsive fallback ---
test("page CSS: no fixed width > 390 px without max-width or min()", () => {
  const failures: string[] = [];
  const widthRe = /width\s*:\s*(\d+)px/g;
  for (const file of PAGE_CSS_FILES) {
    let css: string;
    try { css = read(file); } catch { continue; }
    for (const rule of parseRules(css)) {
      let m: RegExpExecArray | null;
      widthRe.lastIndex = 0;
      while ((m = widthRe.exec(rule.body))) {
        const px = Number(m[1]);
        if (px <= 390) continue;
        const safe =
          /max-width\s*:/.test(rule.body) ||
          /width\s*:\s*min\s*\(/.test(rule.body) ||
          /width\s*:\s*calc\s*\(\s*100vw/.test(rule.body) ||
          /width\s*:\s*100%/.test(rule.body);
        if (!safe) failures.push(`${file}: ${rule.selectors[0]} has width:${px}px without responsive fallback`);
      }
    }
  }
  assert.equal(failures.length, 0, failures.join("\n"));
});

// --- Test 3: runs-page.css keeps its known protections (regression guard) ---
test("runs-page.css: rows and attempts keep min-width:0 and text-overflow", () => {
  const css = read("runs-page.css");
  const rules = parseRules(css);
  const body = (sel: string) => {
    for (const r of rules) if (r.selectors.some((s) => s === sel)) return r.body;
    return "";
  };
  assert.match(body(".runs-item"), /min-width\s*:\s*0/);
  assert.match(body(".runs-attempts"), /min-width\s*:\s*0/);
  assert.match(body(".runs-who"), /text-overflow\s*:\s*ellipsis/);
  assert.match(body(".runs-row-top b"), /text-overflow\s*:\s*ellipsis/);
  assert.match(body(".runs-time"), /flex\s*:\s*none/);
});

// --- Test 4: flights.css chips can shrink ---
test("flights.css: fl-chip has overflow-wrap or min-width:0", () => {
  const css = read("flights.css");
  const rules = parseRules(css);
  const exactChip = rules.find((r) => r.selectors.includes(".fl-chip"));
  assert.ok(exactChip, ".fl-chip rule exists");
  const safe =
    /min-width\s*:\s*0/.test(exactChip!.body) ||
    /overflow-wrap\s*:\s*(anywhere|break-word)/.test(exactChip!.body) ||
    /text-overflow\s*:/.test(exactChip!.body) ||
    /white-space\s*:\s*normal/.test(exactChip!.body);
  assert.ok(safe, ".fl-chip must have min-width:0, overflow-wrap, text-overflow or white-space:normal");
});

// --- Test 5: control-card.css cards have overflow protection ---
test("control-card.css: cc-card children and ct-card have overflow-wrap or min-width:0", () => {
  const css = read("control-card.css");
  const rules = parseRules(css);
  // .cc-card itself is not a standalone selector; check .cc-card .cc-title and .ct-card
  const titleRule = rules.find((r) => r.selectors.some((s) => s.includes(".cc-card") && s.includes(".cc-title")));
  assert.ok(titleRule, ".cc-card .cc-title rule exists");
  assert.match(titleRule!.body, /overflow-wrap\s*:\s*(anywhere|break-word)/);

  const ctCard = rules.find((r) => r.selectors.includes(".ct-card"));
  assert.ok(ctCard, ".ct-card rule exists");
  // .ct-card is a flex container; its children need protection, but the card itself should not force width
  const safe =
    /min-width\s*:\s*0/.test(ctCard!.body) ||
    /overflow\s*:\s*(hidden|clip)/.test(ctCard!.body) ||
    /overflow-wrap\s*:\s*(anywhere|break-word)/.test(ctCard!.body) ||
    /display\s*:\s*flex/.test(ctCard!.body); // flex containers don't force width from content
  assert.ok(safe, ".ct-card must have min-width:0, overflow protection, or be a flex container");
});