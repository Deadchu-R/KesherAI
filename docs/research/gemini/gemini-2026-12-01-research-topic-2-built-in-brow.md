# Research topic 2: Built-in browser…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

KesherAI#15 Research topic 2: Built-in browser…

## Executive Overview

For **KesherAI's** built-in browser—embedded inside **Electron (`webContents`)** on desktop and **`WKWebView` / Android `WebView`** on mobile—grounding is the single largest determinant of per-step token cost, round-trip latency, and click reliability. Raw HTML pages routinely consume **50,000–200,000 tokens** per step, making multi-step browsing slow and expensive.

Modern browser agents converge on three grounding paradigms:
1. **Chromium Accessibility Tree (`Accessibility.getFullAXTree` via CDP):** Extracts semantic roles, accessible names, states, and backend node IDs (`@e1`, `@e2`), cutting page size by ~90–95% (typically **400–3,000 tokens**).
2. **DOM Pruning & Occlusion Filtering (Browser Use / Agent-First-Browse / Stagehand):** Walks the live DOM + computed styles + `document.elementFromPoint` hit-testing inside the page context to strip hidden/occluded elements and attach bounding boxes.
3. **Set-of-Mark (SoM) Screenshot Overlays (Skyvern / OmniParser / SoM):** Paints numbered bounding boxes onto a downscaled screenshot so a Vision-Language Model (VLM) selects an integer ID instead of regressing raw `(x, y)` coordinates.

Crucially, **mobile WebViews (`WKWebView` on iOS, Android `WebView`) do not expose Chrome DevTools Protocol (`Accessibility.getFullAXTree`) in production apps**. A unified grounding layer for KesherAI must therefore separate **action grounding** from **transport**, using CDP `getFullAXTree` on Electron while falling back to an injected JavaScript DOM/ARIA + `elementFromPoint` pruner on mobile WebViews, with on-demand Set-of-Mark screenshots when structural trees go sparse.

---

## Competitor & Approach Breakdown

### 1. Chromium Accessibility Tree (`Accessibility.getFullAXTree` / Playwright MCP / IronClaw / FlashBrowse)

* **Links:** [Microsoft Playwright MCP](https://github.com/microsoft/playwright-mcp) | [CraftBot AX-Tree Token Analysis (Nov 2026)](https://craftbot.live/blog/your-ai-agent-cant-log-into-anything) | [FlashBrowse Pure-Rust CDP Engine (Nov 2026)](https://dev.to/nhrdev/101-stars-building-a-pure-rust-browser-engine-for-llm-agents-f10) | [IronClaw AX-Tree Ref Spec](https://github.com/nearai/ironclaw/issues/2360)
* **How it works:** Queries Chromium's internal accessibility tree via CDP `Accessibility.getFullAXTree`, filters out `ignored` and non-interactive static nodes, assigns monotonic short handles (`@e1`, `@e2`, ...), and executes clicks/typing via `DOM.resolveNode` / `Input.dispatchMouseEvent` using `backendDOMNodeId`.
* **Token Cost:** **200–3,000 tokens** per page when pruned to interactive roles and landmark context (93–98% reduction vs. raw HTML).
* **Speed:** **50–250 ms** per snapshot once the DOM settles (Chromium populates the AX tree ~200–400 ms after hydration). No image encoding or vision-token prefill overhead.
* **Click Accuracy & Failure Modes:** Near-100% accuracy on standard semantic HTML, forms, and ARIA-compliant apps because actions target `backendDOMNodeId` directly rather than fragile CSS selectors or pixel coordinates. **Fails** on `<canvas>` UIs (Figma, Google Sheets, maps), unlabeled icon buttons (`<div>` with CSS background SVG and no `aria-label`), and mobile `WKWebView` (no CDP).

### 2. DOM Pruning & Adaptive Hybrid Grounding (Browser Use / Stagehand / Agent-First-Browse)

* **Links:** [browser-use/browser-use](https://github.com/browser-use/browser-use) | [Browser Use 2026 Architecture Guide](https://rpabotsworld.com/browser-use-open-source-ai-browser-agent-rpa-guide/) | [Stagehand by Browserbase](https://github.com/browserbase/stagehand) | [Agent-First-Browse Occlusion Pruning](https://github.com/SandeepAi369/Agent-first-browse)
* **How it works:**
  * **Browser Use** injects a lightweight DOM walker that filters visible interactive elements, checks viewport intersection, assigns numeric indices, and uses a 3-tier **adaptive vision escalation** (`SKIP` -> `LIGHTWEIGHT` OCR -> `FULL` Set-of-Mark screenshot) only when DOM text is ambiguous or sparse. Achieves **89.1% on WebVoyager** (highest among open-source agents).
  * **Agent-First-Browse** adds `MutationObserver` adaptive settle (replacing fixed sleeps) and **`document.elementFromPoint` + Shadow DOM paint-order occlusion pruning**, removing links trapped behind cookie banners or modals (up to 95% token savings).
  * **Stagehand** exposes atomic primitives (`observe`, `act`, `extract`) over accessibility/DOM snapshots and caches successful element mappings by layout hash so repeat workflows skip LLM inference.
* **Token Cost:** **600–3,500 tokens** in text-only mode; **+1,000–2,000 vision tokens** when escalating to a 1280x720 screenshot.
* **Speed:** **80–300 ms** for injected JS DOM walk + `elementFromPoint` hit-testing; works identically in Electron `webContents.executeJavaScript` and mobile `WKWebView` / Android `WebView`.
* **Click Accuracy & Failure Modes:** High accuracy on SPAs, Shadow DOM web components, and modal-heavy pages because `elementFromPoint` catches visually occluded elements that `getFullAXTree` falsely marks visible. Still blind to pure `<canvas>` / WebGL controls unless paired with visual fallback.

### 3. Set-of-Mark (SoM) Screenshot Overlays & Vision Grounding (Skyvern / Microsoft SoM / OmniParser V2)

* **Links:** [Skyvern-AI/skyvern](https://github.com/Skyvern-AI/skyvern) | [Microsoft Set-of-Mark (`microsoft/SoM`)](https://github.com/microsoft/SoM) | [Microsoft OmniParser V2](https://arxiv.org/html/2502.16161v2) | [Set-of-Mark Visual Grounding Guide (Oct 2026)](https://dev.to/nughes/visual-grounding-for-ai-agents-set-of-mark-prompting-and-reliable-ui-clicks-4n7) | [Probe-to-Act Active Visual Probing (Sept 2026)](https://arxiv.org/html/2609.33646v1)
* **How it works:**
  * **Skyvern** (~85.9% WebVoyager) combines DOM bounding boxes with vision-LLM reasoning to locate targets across unseen layouts and complex multi-step forms without brittle selectors.
  * **Set-of-Mark (SoM)** draws high-contrast numbered tags (`[1]`, `[2]`, ...) over candidate bounding boxes on a WebP screenshot (max 1280px wide) alongside a compact legend (`[12] button "Submit"`), turning continuous coordinate regression into discrete multiple-choice selection.
  * **OmniParser V2** runs a fine-tuned icon detector + captioner (~0.6–0.8s on desktop GPU) to generate SoM boxes from raw pixels even when DOM/AX metadata is completely absent.
* **Token Cost:** **1,200–3,000+ tokens per step** (1,000–2,000 image tile tokens + legend text), roughly **2–3x higher** than pruned AX/DOM text.
* **Speed:** **400–1,200 ms** extra per step (screenshot capture + canvas overlay painting + WebP compression + heavier VLM prefill).
* **Click Accuracy & Failure Modes:** Highest accuracy on visually ambiguous layouts ("five identical 'Edit' buttons in a table row"), icon-only toolbars, and `<canvas>` elements. **Degrades sharply** when mark density exceeds ~120 boxes on dense pages (overlapping labels obscure text) or when DPI/devicePixelRatio scaling mismatches occur on Retina/mobile screens.

---

## Head-to-Head Comparison

| Metric | Chromium `getFullAXTree` (CDP) | Pruned DOM + `elementFromPoint` | Set-of-Mark (SoM) Screenshot |
| :--- | :--- | :--- | :--- |
| **Tokens / Step** | **400 – 2,500** (lowest) | **600 – 3,500** | **1,500 – 4,000+** (image + legend) |
| **Capture Latency** | **50 – 200 ms** (Electron CDP) | **80 – 250 ms** (in-page JS) | **400 – 1,000 ms** (render + WebP + VLM) |
| **Electron Desktop Support** | Native (`webContents.debugger`) | Native (`executeJavaScript`) | Native (`capturePage` + overlay) |
| **iOS / Android WebView Support** | **No** (no CDP in `WKWebView`) | **Yes** (injected JS bridge) | **Yes** (`takeSnapshot` + overlay) |
| **Occlusion / Modal Awareness** | Weak (includes hidden-behind-modal nodes) | **Strong** (`elementFromPoint` hit-test) | **Strong** (visual viewport only) |
| **Canvas / Unlabeled Icon Grounding** | Fails | Fails without OCR/vision | **Strong** (sees rendered pixels) |
| **Multi-Turn Context Retention** | Cheap to keep 2–3 recent tree diffs | Cheap to keep diffs | Prohibitive to retain past images |

---

## What to Take and What to Leave

* **Take:**
  1. **Unified Compact Element Reference Schema (`@e1`, `@e2`, ...):** Represent every visible, unoccluded interactive element identically across desktop and mobile as `[ref] role "accessible_name" (state) @x,y,w,h`, keeping typical pages under **1,200 tokens**.
  2. **Two-Tier Extraction Engine:**
     * **Desktop (Electron):** Fuse CDP `Accessibility.getFullAXTree` (for canonical ARIA roles/names and `backendDOMNodeId`) with a lightweight injected `elementFromPoint` visibility/occlusion pass so background elements behind modals are pruned.
     * **Mobile (`WKWebView` / Android `WebView`):** Run the same injected JS DOM/ARIA + `elementFromPoint` pruner (piercing open Shadow DOM roots) to emit the exact same `@eN` schema without needing CDP.
  3. **Adaptive On-Demand Set-of-Mark Escalation (Browser Use / Probe-to-Act pattern):** Default to text-only `@eN` snapshots (zero image tokens). Automatically capture a capped-density (max 80 marks, WebP quality 75, max 1280px) Set-of-Mark screenshot **only** when:
     * Interactive element count is suspiciously low (`< 3` elements on a non-empty viewport, e.g., `<canvas>` or custom WebGL),
     * Multiple candidate elements share identical roles/labels (e.g., 5 unlabeled icon buttons), or
     * The previous click caused zero DOM mutation and zero URL change (retry with visual grounding).
  4. **`MutationObserver` Adaptive Settle + Layout-Hash Action Cache (Agent-First-Browse / Stagehand):** Replace hardcoded `sleep(1000)` waits with a 250 ms DOM quiet-window observer, and hash `(origin + pathname + sorted_ref_roles_and_names)` to cache deterministic element mappings for repeated user flows.
* **Leave:**
  1. **Always-on full-page Set-of-Mark screenshots** on every step—burns 2–3x tokens, adds ~600 ms/step latency, and clutters dense pages with 200+ overlapping boxes.
  2. **Raw HTML or full unpruned `getFullAXTree` dumps**—blows out context windows and degrades reasoning accuracy.
  3. **Python sidecars (Playwright/Selenium/OmniParser) inside KesherAI's desktop/mobile app**—Electron `webContents` and native mobile WebViews already own the browser process directly; adding a Python browser driver duplicates memory and breaks mobile packaging.

---

## Concrete Implementation Plan for KesherAI

1. **Standardize the `PageObservation` & `ElementRef` Contract:**
   * Define a platform-agnostic JSON/TypeScript schema (`url`, `title`, `viewport`, `scroll_pct`, `elements: Array<{ ref: string, role: string, name: string, value?: string, state?: string, bbox: [number, number, number, number] }>`, `optional_som_webp?: string`).
2. **Build the Shared In-Page DOM/ARIA + Occlusion Pruner (`grounding-probe.js`):**
   * Write a self-contained, zero-dependency JS script (< 8 KB minified) injected into both Electron `webContents` and mobile `WKWebView` / Android `WebView`.
   * Traverse visible DOM + open Shadow Roots, compute accessible names (`aria-label`, `aria-labelledby`, `<label>`, `innerText`, `alt`, `title`), filter off-screen nodes, and verify top-layer visibility via `document.elementFromPoint(cx, cy)` to drop occluded elements behind modals/cookie banners.
   * Assign ephemeral `data-kesher-ref="e1"` attributes (or WeakMap references in JS) and return normalized viewport coordinates.
3. **Enhance Electron Desktop with CDP `Accessibility.getFullAXTree` Fusion:**
   * Attach `webContents.debugger` (`1.3`) in Electron's main process.
   * Merge `Accessibility.getFullAXTree` semantic roles/states with `grounding-probe.js` occlusion results, and dispatch trusted input events via `Input.dispatchMouseEvent` / `Input.insertText` (bypassing synthetic JS event blocks).
4. **Implement `MutationObserver` Settle & Post-Action Verification:**
   * Before capturing a snapshot, wait for `document.readyState === 'complete'` and a 250 ms `MutationObserver` quiet window (capped at 2.5 s timeout).
   * After executing `click(@eN)` or `type(@eN, text)`, verify state transition (URL change, DOM mutation count, or focused element change); if unchanged, trigger automatic visual escalation.
5. **Add On-Demand Set-of-Mark (SoM) Visual Fallback:**
   * When escalation triggers, paint high-contrast numbered badges (`pointer-events: none`) onto only the top-80 ambiguous/unlabeled bounding boxes, capture the viewport (`webContents.capturePage()` on Electron; `WKWebView.takeSnapshot` / `PixelCopy` on mobile), encode to WebP (max 1280px, quality 75), remove the overlay immediately, and send the image alongside the compact `@eN` legend.
6. **Add Layout-Hash Action Caching:**
   * Store verified `(layout_hash, intent_embedding_or_key) -> selector/ref_signature` entries in KesherAI's local SQLite store so recurring site interactions execute in < 50 ms without an LLM call.

---

## Recommended Languages & Runtimes per Component

* **In-Page DOM/ARIA Walker, Occlusion Pruner & SoM Overlay Renderer:** **Vanilla TypeScript compiled to a single minified ES2020 IIFE (`grounding-probe.js`)** — runs natively inside Chromium (`webContents`), WebKit (`WKWebView`), and Android `WebView` with zero bridge serialization overhead per DOM node.
* **Electron Browser Controller & CDP AX-Tree Fusion:** **TypeScript in Electron Main Process (`webContents.debugger`)** — direct in-process access to CDP commands and `webContents.capturePage()` without WebSocket hop latency.
* **Mobile WebView Bridges:** **Swift (`WKWebView.evaluateJavaScript` + `takeSnapshot`)** on iOS and **Kotlin (`WebView.evaluateJavascript` + `PixelCopy`)** on Android.
* **Fast WebP Compression & Perceptual Layout Hashing:** **Rust (`image` / `webp` crates via `napi-rs` / `UniFFI`)** — encodes 1280x720 screenshots to WebP in < 15 ms on desktop and mobile.

---

## Sources

1. **Microsoft Playwright MCP (Accessibility-Tree-First Browser Control)**: https://github.com/microsoft/playwright-mcp
2. **CraftBot Live: AI Agent Login & Accessibility Tree Token Cost Benchmarks** (Nov 2026): https://craftbot.live/blog/your-ai-agent-cant-log-into-anything
3. **FlashBrowse: Pure-Rust CDP Browser Engine & AX-Tree Compression** (Nov 2026): https://dev.to/nhrdev/101-stars-building-a-pure-rust-browser-engine-for-llm-agents-f10
4. **IronClaw Issue #2360: CDP `Accessibility.getFullAXTree` `@eN` Element Ref Design** (2026): https://github.com/nearai/ironclaw/issues/2360
5. **AISmith: AI Browser Automation — DOM vs Accessibility Tree vs Vision** (Nov 2026): https://aismith.dev/insights/browser-automation-for-ai-agents-dom-vs-vision
6. **browser-use/browser-use GitHub Repository**: https://github.com/browser-use/browser-use
7. **RPA Bots World: browser-use 2026 Architecture & Adaptive Vision Guide** (Oct 2026): https://rpabotsworld.com/browser-use-open-source-ai-browser-agent-rpa-guide/
8. **SandeepAi369/Agent-First-Browse: Paint-Order Occlusion Pruning & Adaptive Settle** (Nov 2026): https://github.com/SandeepAi369/Agent-first-browse
9. **Browserbase Stagehand (`act`, `extract`, `observe` & Action Caching)**: https://github.com/browserbase/stagehand
10. **Skyvern-AI/skyvern GitHub Repository**: https://github.com/Skyvern-AI/skyvern
11. **Microsoft Set-of-Mark (`microsoft/SoM`) Visual Prompting**: https://github.com/microsoft/SoM
12. **Microsoft OmniParser V2: Structured-Points-of-Thought for GUI Parsing**: https://arxiv.org/html/2502.16161v2
13. **Visual Grounding for AI Agents: Set-of-Mark Prompting & Reliable UI Clicks** (Oct 2026): https://dev.to/nughes/visual-grounding-for-ai-agents-set-of-mark-prompting-and-reliable-ui-clicks-4n7
14. **Probe to Act: Elevating Browser-Use Agent via Active Visual Probing** (Sept 2026): https://arxiv.org/html/2609.33646v1
15. **Efficient GUI Agents: A Systems Survey of Observation, Memory, and Compute** (Sept 2026): https://arxiv.org/html/2609.02309v1
16. **LumaBrowser API Docs: Electron `webContents.debugger` CDP Integration** (Nov 2026): https://lumabyte.com/apis

Tasks:
- [S] Define the cross-platform `PageObservation` and `@eN` `ElementRef` JSON schema in KesherAI's shared browser agent module.
- [M] Implement `grounding-probe.js` with Shadow-DOM traversal, accessible-name computation, `MutationObserver` settle, and `document.elementFromPoint` occlusion pruning.
- [M] Wire Electron's `webContents.debugger` (`Accessibility.getFullAXTree` + `Input.dispatchMouseEvent`) to fuse CDP semantic roles with `grounding-probe.js` visibility data.
- [M] Implement native iOS (`WKWebView`) and Android (`WebView`) bridges executing `grounding-probe.js` and returning unified `@eN` observations.
- [M] Add adaptive Set-of-Mark (SoM) WebP visual escalation (capped at 80 marks) when structural extraction returns sparse/ambiguous targets or a click fails verification.
- [S] Add a local SQLite layout-hash action cache to replay verified element targets without redundant LLM calls.

## Sources

- [Microsoft Playwright MCP](https://github.com/microsoft/playwright-mcp)
- [AI Agent Login: Authentication and Browser Automation | CraftBot Live](https://craftbot.live/blog/your-ai-agent-cant-log-into-anything)
- [101 Stars Building a Pure-Rust Browser Engine for LLM Agents (FlashBrowse)](https://dev.to/nhrdev/101-stars-building-a-pure-rust-browser-engine-for-llm-agents-f10)
- [IronClaw Issue #2360: CDP Accessibility.getFullAXTree Element Refs](https://github.com/nearai/ironclaw/issues/2360)
- [AI Browser Automation: DOM vs Accessibility Tree vs Vision | AISmith](https://aismith.dev/insights/browser-automation-for-ai-agents-dom-vs-vision)
- [browser-use/browser-use GitHub Repository](https://github.com/browser-use/browser-use)
- [browser-use Guide (2026) - Open-Source AI Browser Agent](https://rpabotsworld.com/browser-use-open-source-ai-browser-agent-rpa-guide/)
- [SandeepAi369/Agent-first-browse: Paint-Order Occlusion Pruning](https://github.com/SandeepAi369/Agent-first-browse)
- [Browserbase Stagehand GitHub Repository](https://github.com/browserbase/stagehand)
- [Skyvern-AI/skyvern GitHub Repository](https://github.com/Skyvern-AI/skyvern)
- [Microsoft Set-of-Mark (SoM) Prompting](https://github.com/microsoft/SoM)
- [OmniParser V2: Structured-Points-of-Thought for Unified Visual Text Parsing](https://arxiv.org/html/2502.16161v2)
- [Visual Grounding for AI Agents: Set-of-Mark Prompting and Reliable UI Clicks](https://dev.to/nughes/visual-grounding-for-ai-agents-set-of-mark-prompting-and-reliable-ui-clicks-4n7)
- [Probe to Act: Elevating Browser-Use Agent via Active Visual Probing](https://arxiv.org/html/2609.33646v1)
- [Efficient GUI Agents: A Systems Survey of Observation, Memory, and Compute](https://arxiv.org/html/2609.02309v1)
- [LumaBrowser API Docs: Electron webContents.debugger CDP](https://lumabyte.com/apis)

## Tasks

- S: Define the cross-platform `PageObservation` and `@eN` `ElementRef` JSON schema in KesherAI's shared browser agent module. (done when: TypeScript/JSON schema validates and serializes `@eN` element refs across Electron and mobile test fixtures.)
- M: Implement `grounding-probe.js` with Shadow-DOM traversal, accessible-name computation, `MutationObserver` settle, and `document.elementFromPoint` occlusion pruning. (done when: `grounding-probe.js` extracts visible interactive elements under 150 ms and drops links hidden behind modal overlays in unit tests.)
- M: Wire Electron's `webContents.debugger` (`Accessibility.getFullAXTree` + `Input.dispatchMouseEvent`) to fuse CDP semantic roles with `grounding-probe.js` visibility data. (done when: Electron built-in browser executes end-to-end click/type tasks using fused CDP AX-tree + occlusion refs with under 2,500 tokens per step.)
- M: Implement native iOS (`WKWebView`) and Android (`WebView`) bridges executing `grounding-probe.js` and returning unified `@eN` observations. (done when: iOS `WKWebView` and Android `WebView` return matching `@eN` observations and execute clicks accurately on responsive web pages.)
- M: Add adaptive Set-of-Mark (SoM) WebP visual escalation (capped at 80 marks) when structural extraction returns sparse/ambiguous targets or a click fails verification. (done when: On `<canvas>` and unlabeled-icon test pages, failed or sparse DOM snapshots automatically trigger a <=80-mark WebP screenshot and click the target element.)
- S: Add a local SQLite layout-hash action cache to replay verified element targets without redundant LLM calls. (done when: Repeat actions on previously seen page layouts hit the SQLite cache and execute without invoking the LLM.)

## Language and weight

TypeScript inside Electron (`webContents.debugger` CDP) and mobile (`WKWebView` / Android `WebView` injected JS bridge) for DOM/AX extraction, paired with a lightweight Rust/C++ WebP encoder (`image` / `webp` crate) for on-demand screenshots—zero Python sidecar required. First benchmark to measure: end-to-end perception latency (ms) and prompt token count per step across 20 real SPAs (including Shadow DOM and `<canvas>` apps) comparing pruned AX-tree (`@eN` refs) vs. AX-tree + Set-of-Mark WebP fallback.
