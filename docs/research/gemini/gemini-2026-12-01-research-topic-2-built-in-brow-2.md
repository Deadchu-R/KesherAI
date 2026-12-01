# Research topic 2: Built-in browser…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

KesherAI#15 Research topic 2: Built-in browser…

## Executive Overview

For KesherAI's built-in browser agent—spanning both **Electron desktop** (where Chromium DevTools Protocol is available) and **mobile** (Android `WebView` / iOS `WKWebView`, where CDP is either restricted or absent)—the perception layer directly governs **token cost, per-step latency, and click accuracy**.

Empirical benchmarks from late 2025 and 2026 prove that no single representation dominates every surface:
*   **Raw HTML** averages 50,000–200,000 tokens per page and fails on dynamic shadow DOM/canvas states ([CraftBot Live Benchmark](https://craftbot.live/blog/your-ai-agent-cant-log-into-anything)).
*   **Raw `Accessibility.getFullAXTree` JSON** reaches ~398,000 tokens on complex pages ([Caveman Browse Benchmark](https://github.com/JuliusBrussee/caveman/blob/main/browse/BENCHMARK.md)), but when pruned and serialized to compact YAML/indented text, drops by **96–98%** to 200–3,000 tokens.
*   **DOM + AX Pruning** (Browser Use / Stagehand) achieves **96–97% action accuracy** at ~1,965–3,196 tokens per correct answer ([Stagehand October 2026 Benchmark](https://www.stagehand.dev/blog/html-vs-markdown-vs-accessibility-tree-llm)).
*   **Set-of-Mark (SoM) Vision Overlays** resolve `<canvas>`, WebGL, and unlabeled icon targets that lack semantic nodes, but add **~0.8 seconds of inference latency** per screenshot and degrade on dense screens (> 150 marks) or below-the-fold elements ([Blaxel Browser Agents](https://blaxel.ai/blog/browser-automation-agents), [Agentic Patterns Hybrid Grounding](https://www.agentic-patterns.com/patterns/hybrid-gui-visual-grounding)).

---

## What Each Competitor Does

### 1. Chromium Accessibility Tree (`Accessibility.getFullAXTree` / Playwright `ariaSnapshot`)

*   **How It Works:** Connects via Chrome DevTools Protocol (`cdpSession.send('Accessibility.getFullAXTree')`) or Playwright's `locator('body').ariaSnapshot()` to read Blink's semantic tree (ARIA roles, computed accessible names, checked/expanded/disabled states, and backend DOM node IDs) ([Chrome DevTools Blog](https://developer.chrome.com/blog/full-accessibility-tree), [Medium: How AI Agents Actually See the Web](https://medium.com/@pavel.automation/how-ai-agents-actually-see-the-web-ab139f60a58d)).
*   **Implementations:** Playwright MCP, Caveman (`JuliusBrussee/caveman`), and VibeBrowser ([VibeBrowser Blog](https://www.vibebrowser.app/blog/serializing-accessibility-trees-for-browser-agents)).
*   **Token Cost & Performance:** Raw CDP `getFullAXTree` outputs verbose JSON with ignored layout nodes and platform IDs (~398,494 tokens on heavy pages). Compact serialization (filtering ignored nodes, keeping role/name/state/UID) shrinks this to **134–6,527 tokens** (96.06% reduction in Caveman benchmarks), and **incremental diffs** (emitting `[ref=e5 unchanged]` for static subtrees) shrink follow-up steps to a few hundred tokens ([Caveman Browse Benchmark](https://github.com/JuliusBrussee/caveman/blob/main/browse/BENCHMARK.md), [Medium: Incremental Diffs](https://medium.com/@pavel.automation/how-ai-agents-actually-see-the-web-ab139f60a58d)).
*   **Blind Spots:** Default single-frame `ariaSnapshot()` misses cross-origin `<iframe>` subtrees and closed Shadow DOM roots (scoring 0/21 on iframe/shadow tasks in Stagehand's benchmark unless CDP iterates `Target.getTargets` / frame trees) and cannot see `<canvas>` or unlabeled SVG icons ([Stagehand October 2026 Benchmark](https://www.stagehand.dev/blog/html-vs-markdown-vs-accessibility-tree-llm)).

### 2. DOM Pruning & Hybrid AX-DOM Serialization (Browser Use & Stagehand)

*   **Browser Use (`browser-use/browser-use`):**
    *   **How It Works:** Walks the live DOM + computed styles + bounding rects to filter exclusively for **visible, interactive elements** (inputs, buttons, links, selects, custom click handlers), assigns numeric indices (`[0]`, `[1]`, ...), and optionally captures a screenshot only when visual verification is requested ([Browser Use Bench v2.1](https://browser-use.com/benchmarks/agents), [Hokai Browser Use Review](https://hokai.io/hub/agents/browser-use)).
    *   **Benchmarks:** Scores **72.9%** on Browser Use Bench v2.1 (180 live-website tasks) at **$0.11/task** with `BU fast`, and **97% act accuracy** at **1,965 tokens per correct answer** in Stagehand's comparative evaluation ([Stagehand October 2026 Benchmark](https://www.stagehand.dev/blog/html-vs-markdown-vs-accessibility-tree-llm)).
    *   **Flaws:** Aggressive single-character text filtering can strip pagination numbers (`"2"`–`"9"`), and dropping non-interactive surrounding text lowers pure read/extraction accuracy (86%) unless paired with layout context.
*   **Stagehand v4 (`browserbasehq/stagehand`):**
    *   **How It Works:** Runs an in-browser extension / injected script that merges a **pruned DOM** with the **Accessibility Tree**, preserving structural hierarchy and form states alongside actionable refs (`act()`, `observe()`, `extract()`) ([4Geeks Stagehand v4 Guide](https://4geeks.com/en/blog/ai-tools/what-is-stagehand)).
    *   **Benchmarks:** Achieves **96% read accuracy and 97% act accuracy** (zero coverage failures across iframes/shadow roots), at ~1.74× the token count of Browser Use (3,196 tokens per correct answer) ([Stagehand October 2026 Benchmark](https://www.stagehand.dev/blog/html-vs-markdown-vs-accessibility-tree-llm)).
*   **Academic DOM Downsampling (`D2Snap`):**
    *   Parametrically downsamples DOM elements ($r_e$), attributes ($r_a$), and text ($r_t$), cutting raw DOM size by ~80% while lifting task success from 42.3% (raw DOM) to 73.1% ([arXiv:2508.04412 D2Snap](https://arxiv.org/html/2508.04412v3)).

### 3. Set-of-Mark (SoM) Screenshot Overlays & Vision-First Agents (Skyvern, OmniParser, UI-TARS)

*   **Set-of-Mark Prompting (`arXiv:2310.11441`):**
    *   **How It Works:** Overlays numbered bounding-box tags (`[12]`) onto interactive regions in a screenshot—derived either from DOM bounding boxes or a vision detector like Microsoft's **OmniParser**—turning pixel coordinate regression into a discrete multiple-choice ID selection ([arXiv:2310.11441 Set-of-Mark](https://arxiv.org/html/2310.11441v2), [DEV: Visual Grounding & SoM](https://dev.to/nughes/visual-grounding-for-ai-agents-set-of-mark-prompting-and-reliable-ui-clicks-4n7)).
    *   **OmniParser Impact:** Parsing raw screenshots into labeled element regions lifts multimodal grounding accuracy on ScreenSpot from **70.5% to 93.8%** ([Neeh SDK Ink Accessibility Tree](https://github.com/kunwarpadda/Neeh-SDK/blob/main/spec/ink-accessibility-tree.md)).
*   **Skyvern (`Skyvern-AI/skyvern`):**
    *   **How It Works:** Vision-first Planner → Actor → Validator loop operating primarily on screenshots and visual element detection so it survives obfuscated DOMs, nested shadow roots, and legacy portals ([Mediar: Skyvern vs](https://www.mediar.ai/alternative/skyvern-vs), [DEV: Framework Wars](https://dev.to/stevengonsalvez/browser-tools-for-ai-agents-part-2-the-framework-wars-browser-use-stagehand-skyvern-4gn)).
*   **Mobile & Native Grounding (`Mobilerun`, `UI-TARS`, `UGround`):**
    *   Mobile agents combine OS accessibility trees (`AccessibilityNodeInfo` on Android, `UIAccessibility` on iOS) as the fast default (~200–1,500 tokens) with labeled screenshot grids/SoM as a fallback for WebViews, canvases, and games ([Mobilerun: Why Agent Taps Miss](https://mobilerun.ai/blog/posts/why-agent-taps-miss), [arXiv:2501.12326 UI-TARS](https://arxiv.org/html/2501.12326v1), [ICLR 2025 UGround](https://proceedings.iclr.cc/paper_files/paper/2025/file/4ca0e369689dadb25a5345ba9755ad6f-Paper-Conference.pdf)).
*   **Flaws of Vision/SoM-Only:** Every screenshot adds ~1,337+ image tokens and ~0.8s latency; misses **100% of elements below the fold** without scrolling (0/27 in Stagehand's test); and painting > 150–300 marks on dense dashboards causes label occlusion and accuracy drops ([Stagehand October 2026 Benchmark](https://www.stagehand.dev/blog/html-vs-markdown-vs-accessibility-tree-llm), [Agentic Patterns Hybrid Grounding](https://www.agentic-patterns.com/patterns/hybrid-gui-visual-grounding)).

---

## Comparative Matrix

| Grounding Method | Avg. Tokens / Step | Added Latency / Step | Read / Act Accuracy | Below-the-Fold Visibility | Canvas / Unlabeled Icons | Mobile `WKWebView` Support |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **Raw `getFullAXTree` JSON** | 50k–400k | 50–150 ms (IPC) | High (if within context) | Yes | Blind | No CDP on iOS `WKWebView` |
| **Pruned AX Tree + Incremental Diffs** | 200–2,500 | 10–25 ms | ~88% read / ~83% act | Yes (with scroll flags) | Blind | Requires JS bridge on iOS |
| **Pruned Interactive DOM + AX (Hybrid)** | 1,200–4,500 | 15–35 ms | **96% read / 97% act** | Yes (full DOM + viewport tag) | Weak (sees tag only) | **Full** (via injected JS walker) |
| **Set-of-Mark (SoM) Overlay + List** | 1,500–3,500 + image | +800 ms (vision encode) | ~90–94% (above fold) | **No** (viewport only) | **Strong** | Full (screenshot + JS boxes) |
| **Pure Screenshot Coordinates** | 1,337+ image tokens | +800 ms | ~72% read / ~73% act | **No** | Strong (with UI-TARS) | Full (prone to DPI drift) |

---

## What to Take and What to Leave

### What to Take
1.  **Take a Unified Pruned Interactive DOM + Accessibility Serializer as the Primary Layer (Stagehand / Browser Use pattern):** Combine ARIA roles/names/states with pruned DOM interactive metadata (`role`, `name`, `value`, `checked/expanded`, `in_viewport`, `bbox`, and a deterministic `uid`). This achieves ~96–97% accuracy at ~1,500–3,000 tokens per page and works identically across Electron and mobile WebViews.
2.  **Take CDP `Accessibility.getFullAXTree` + `DOMSnapshot.captureSnapshot` on Electron Desktop:** On desktop Electron (`<webview>` or Chrome extension bridge), pull the native AX tree and DOM snapshot in one CDP batch across all child frames (`Target.getTargets`) so cross-origin iframes and closed shadow roots are never missed.
3.  **Take an Injected CSP-Safe JS DOM/ARIA Walker on Mobile (`WKWebView` / Android `WebView`):** Because iOS `WKWebView` does not expose CDP, run a lightweight injected JS walker that computes accessible names (`aria-label`, `aria-labelledby`, `<label>`, `innerText`), ARIA states, and `getBoundingClientRect()` in one pass, producing the exact same compact YAML/indented schema as the desktop CDP collector.
4.  **Take Incremental Tree Diffs & Layout-Hash Caching:** After step 0, emit unchanged subtrees as `[ref=e12 unchanged]` and cache grounding resolutions keyed by a hash of `(url_path, sorted_role_name_pairs)` to skip redundant LLM calls on repeated navigation ([DEV: Visual Grounding](https://dev.to/nughes/visual-grounding-for-ai-agents-set-of-mark-prompting-and-reliable-ui-clicks-4n7), [Medium: Incremental Diffs](https://medium.com/@pavel.automation/how-ai-agents-actually-see-the-web-ab139f60a58d)).
5.  **Take On-Demand Set-of-Mark (SoM) Vision Fallback:** Trigger a screenshot with numbered bounding-box marks *only* when: (a) the page has `<canvas>`, WebGL, or unlabeled interactive elements (`button`/`a`/`[onclick]` with empty accessible name), (b) the agent explicitly invokes `inspect_visual(region?)`, or (c) an action fails post-click state verification.

### What to Leave
1.  **Leave raw `getFullAXTree` JSON dumps:** Never pass unfiltered CDP AX JSON to the LLM; its 100k–400k token overhead destroys latency and local-model context budgets.
2.  **Leave always-on screenshots per step (Skyvern / pure vision mode):** Sending screenshots on every step adds ~0.8s latency, blinds the agent to below-the-fold form fields, and breaks local/smaller models that lack high-res GUI grounding fine-tuning.
3.  **Leave aggressive single-character text stripping:** Unlike early Browser Use versions that stripped 1-character text nodes (breaking pagination `"1" "2" "3"` and math/rating controls), preserve single-character text inside interactive elements (`a`, `button`, `[role="button"]`).
4.  **Leave persistent DOM overlays:** Always paint SoM tags on an offscreen image copy or remove the `pointer-events: none` DOM overlay *before* dispatching synthetic clicks so tags never intercept hit-testing or mutate site state.

---

## Concrete Plan for KesherAI

1.  **Standardize the Unified Grounding IR (`KesherPageSnapshot`):**
    *   Define a compact indented text format (modeled on Playwright `ariaSnapshot` + Caveman UIDs) emitted by both desktop and mobile collectors:
        ```text
        [url] https://example.com/settings | [viewport] 1280x800 | [scroll] 0/2400
        - nav "Main":
          - link "Profile" [uid=e1]
          - button "Billing" [uid=e2, expanded=false]
        - main:
          - textbox "API Endpoint" [uid=e3, value="http://127.0.0.1:8080"]
          - checkbox "Local Mode" [uid=e4, checked=true]
          - button "Save" [uid=e5, primary]
        ```
    *   Keep a side-table in local memory mapping `uid -> { backendNodeId | cssSelector | xpath, frameId, bbox: [x, y, w, h] }` so the LLM only outputs `click("e5")` or `type("e3", "...")`.
2.  **Build the Electron Desktop CDP Collector (`packages/browser-grounding-cdp`):**
    *   Attach via `webContents.debugger` (`1.3`) in Electron's main/preload process.
    *   Fetch `DOMSnapshot.captureSnapshot` (with `includeDOMRects: true`) and `Accessibility.getFullAXTree` across the main frame and any out-of-process `<iframe>` targets, fusing them by `backendDOMNodeId` to retain visibility, occlusion (`elementsFromPoint` hit-test check), and ARIA states.
3.  **Build the Mobile WebView JS Walker (`packages/browser-grounding-mobile`):**
    *   Inject a self-contained, zero-dependency JS collector (`< 12 KB` minified) via `WKUserScript` (iOS `WKWebView`) and `evaluateJavascript` (Android `WebView`).
    *   Walk `document.body` + open `shadowRoot`s + same-origin `iframe`s, filtering out `display:none`, `visibility:hidden`, zero-area nodes, and occluded elements; assign `data-kesher-uid` attributes (or WeakMap IDs to avoid mutating the DOM) and return the identical `KesherPageSnapshot` structure.
4.  **Add Incremental Diffing & Token Cap Guardrails:**
    *   Compute a Merkle/structural hash per subtree node. On subsequent turns on the same URL, collapse unchanged subtrees to `- nav "Main" [uid=e0, unchanged]`.
    *   Enforce a configurable token ceiling (e.g., `3,000 tokens` for local 8B–32B models, `6,000 tokens` for cloud frontier models) by prioritizing viewport-visible interactive elements first and summarizing offscreen lists with `[+42 more items below fold]`.
5.  **Implement On-Demand Set-of-Mark (SoM) Fallback & Action Verification:**
    *   When the collector detects >= 1 unlabeled interactive node or `<canvas>`/`svg[role="button"]`, set `visual_fallback_recommended: true` and draw crisp, non-overlapping numbered badges (`[e12]`) onto a downscaled (`1280px` max edge) screenshot buffer—capping marks at 80 per viewport (cropping to the active quadrant if denser).
    *   After every action (`click`, `type`, `select`), run a 150 ms post-action check comparing URL, DOM mutation count, or focused element; if zero change occurred, automatically trigger the SoM visual fallback for retry.

---

## Language & Runtime Suitability per Component

| Component | Recommended Language & Runtime | Rationale |
| :--- | :--- | :--- |
| **Desktop CDP Tree Fusion (`getFullAXTree` + `DOMSnapshot`)** | **TypeScript** (Electron Main / Preload process) | Direct access to Electron's `webContents.debugger` and Chrome Extension `chrome.debugger` APIs with zero cross-language serialization latency. |
| **Mobile WebView DOM/ARIA Walker** | **JavaScript (ES2022)** + **Swift / Kotlin** host wrappers | Runs natively inside `WKWebView` and Android `WebView` JS contexts in < 10 ms, avoiding iOS's lack of CDP and bridging cleanly to native touch dispatch. |
| **Tree Pruner, Differ & Token Budgeter** | **Rust** (compiled to WASM for Electron/Extension and native FFI for Mobile) | Deterministic sub-2 ms tree hashing, incremental diffing, and exact `tiktoken`/BPE token budgeting shared identically across PC, iOS, and Android. |
| **Set-of-Mark (SoM) Image Annotator** | **Rust** (`image` + `ab_glyph` crates) or **OffscreenCanvas** | Draws high-contrast bounding boxes and numeric badges on screenshots in < 8 ms without mutating the live webpage DOM or triggering page `MutationObserver`s. |
| **Action Executor & Occlusion Hit-Tester** | **TypeScript** (CDP `Input.dispatchMouseEvent`) / **Swift & Kotlin** | Dispatches trusted OS/CDP input events at the verified center of `bbox` after confirming `document.elementFromPoint` is not covered by a modal/cookie banner. |

---

## Named Public Sources
1.  **Stagehand Blog: HTML vs Markdown vs Accessibility Tree for LLMs (October 2026 Benchmark):** https://www.stagehand.dev/blog/html-vs-markdown-vs-accessibility-tree-llm
2.  **Browser Use Agent Benchmarks v2.1:** https://browser-use.com/benchmarks/agents
3.  **Hokai: Browser Use Architecture & Benchmarks Review (2026):** https://hokai.io/hub/agents/browser-use
4.  **Caveman Browse Benchmark (`getFullAXTree` vs `ariaSnapshot` Token Reduction):** https://github.com/JuliusBrussee/caveman/blob/main/browse/BENCHMARK.md
5.  **VibeBrowser: How Browser Agents Should Serialize Accessibility Trees (2026):** https://www.vibebrowser.app/blog/serializing-accessibility-trees-for-browser-agents
6.  **Medium (Pavel Automation): How AI Agents Actually See the Web & Incremental Diffs (2026):** https://medium.com/@pavel.automation/how-ai-agents-actually-see-the-web-ab139f60a58d
7.  **CraftBot Live: AI Agent Login, Authentication & AX Tree Token Economics (2026):** https://craftbot.live/blog/your-ai-agent-cant-log-into-anything
8.  **Blaxel: How AI Browser Automation Agents Work (2026):** https://blaxel.ai/blog/browser-automation-agents
9.  **4Geeks: What is Stagehand v4? Browserbase SDK for AI Browser Agents (2026):** https://4geeks.com/en/blog/ai-tools/what-is-stagehand
10. **arXiv:2310.11441 — Set-of-Mark Prompting Unleashes Extraordinary Visual Grounding in GPT-4V:** https://arxiv.org/html/2310.11441v2
11. **DEV Community: Visual Grounding for AI Agents — Set-of-Mark Prompting and Reliable UI Clicks (2026):** https://dev.to/nughes/visual-grounding-for-ai-agents-set-of-mark-prompting-and-reliable-ui-clicks-4n7
12. **Agentic Patterns: Hybrid GUI & Visual Grounding (2026):** https://www.agentic-patterns.com/patterns/hybrid-gui-visual-grounding
13. **Mediar: Skyvern vs Browser Use & Desktop Accessibility Agents (2026):** https://www.mediar.ai/alternative/skyvern-vs
14. **DEV Community: Browser Tools for AI Agents Part 2 — Browser Use, Stagehand, Skyvern (2026):** https://dev.to/stevengonsalvez/browser-tools-for-ai-agents-part-2-the-framework-wars-browser-use-stagehand-skyvern-4gn
15. **arXiv:2508.04412 — D2Snap: Exploring DOM Downsampling for LLM-Based Web Agents:** https://arxiv.org/html/2508.04412v3
16. **Mobilerun: Why Your Agent's Taps Miss — Accessibility Tree vs Vision vs Coordinates (2026):** https://mobilerun.ai/blog/posts/why-agent-taps-miss
17. **arXiv:2501.12326 — UI-TARS: Pioneering Automated GUI Interaction with Native Agents:** https://arxiv.org/html/2501.12326v1
18. **ICLR 2025 — UGround: Navigating the Digital World as Humans Do:** https://proceedings.iclr.cc/paper_files/paper/2025/file/4ca0e369689dadb25a5345ba9755ad6f-Paper-Conference.pdf
19. **Chrome Developers Blog: Full Accessibility Tree in Chrome DevTools:** https://developer.chrome.com/blog/full-accessibility-tree
20. **arXiv:2609.02309 — Efficient GUI Agents: A Systems Survey of Observation, Memory, and Execution:** https://arxiv.org/html/2609.02309v1

Tasks:
- [S] Define the `KesherPageSnapshot` compact text schema and in-memory `uid -> locator/bbox` lookup table shared across desktop and mobile.
- [M] Implement the Electron desktop CDP collector fusing `Accessibility.getFullAXTree` and `DOMSnapshot.captureSnapshot` across main frames and out-of-process iframes.
- [M] Implement the mobile `WKWebView` / Android `WebView` injected JS DOM+ARIA walker with computed accessible names, shadow DOM traversal, and viewport occlusion checks.
- [M] Build the Rust (`WASM` + native FFI) incremental subtree differ and adaptive token budgeter to collapse unchanged nodes and prioritize viewport controls.
- [L] Build the on-demand Set-of-Mark (SoM) screenshot annotator and post-action verification loop for `<canvas>`, unlabeled icons, and failed click retries.

## Sources

- [Stagehand Blog: HTML vs Markdown vs Accessibility Tree for LLMs (October 2026 Benchmark)](https://www.stagehand.dev/blog/html-vs-markdown-vs-accessibility-tree-llm)
- [Browser Use Agent Benchmarks v2.1](https://browser-use.com/benchmarks/agents)
- [Hokai: Browser Use Architecture & Benchmarks Review (2026)](https://hokai.io/hub/agents/browser-use)
- [Caveman Browse Benchmark (getFullAXTree vs ariaSnapshot)](https://github.com/JuliusBrussee/caveman/blob/main/browse/BENCHMARK.md)
- [VibeBrowser: How Browser Agents Should Serialize Accessibility Trees](https://www.vibebrowser.app/blog/serializing-accessibility-trees-for-browser-agents)
- [Medium: How AI Agents Actually See the Web & Incremental Diffs](https://medium.com/@pavel.automation/how-ai-agents-actually-see-the-web-ab139f60a58d)
- [CraftBot Live: AI Agent Login, Authentication & AX Tree Token Economics](https://craftbot.live/blog/your-ai-agent-cant-log-into-anything)
- [Blaxel: How AI Browser Automation Agents Work](https://blaxel.ai/blog/browser-automation-agents)
- [4Geeks: What is Stagehand v4? Browserbase SDK for AI Browser Agents](https://4geeks.com/en/blog/ai-tools/what-is-stagehand)
- [arXiv:2310.11441 — Set-of-Mark Prompting Unleashes Extraordinary Visual Grounding](https://arxiv.org/html/2310.11441v2)
- [DEV Community: Visual Grounding for AI Agents — Set-of-Mark Prompting](https://dev.to/nughes/visual-grounding-for-ai-agents-set-of-mark-prompting-and-reliable-ui-clicks-4n7)
- [Agentic Patterns: Hybrid GUI & Visual Grounding](https://www.agentic-patterns.com/patterns/hybrid-gui-visual-grounding)
- [Mediar: Skyvern vs Browser Use & Desktop Accessibility Agents](https://www.mediar.ai/alternative/skyvern-vs)
- [DEV Community: Browser Tools for AI Agents Part 2 — Browser Use, Stagehand, Skyvern](https://dev.to/stevengonsalvez/browser-tools-for-ai-agents-part-2-the-framework-wars-browser-use-stagehand-skyvern-4gn)
- [arXiv:2508.04412 — D2Snap: Exploring DOM Downsampling for LLM-Based Web Agents](https://arxiv.org/html/2508.04412v3)
- [Mobilerun: Why Your Agent's Taps Miss — Accessibility Tree vs Vision vs Coordinates](https://mobilerun.ai/blog/posts/why-agent-taps-miss)
- [arXiv:2501.12326 — UI-TARS: Pioneering Automated GUI Interaction with Native Agents](https://arxiv.org/html/2501.12326v1)
- [ICLR 2025 — UGround: Navigating the Digital World as Humans Do](https://proceedings.iclr.cc/paper_files/paper/2025/file/4ca0e369689dadb25a5345ba9755ad6f-Paper-Conference.pdf)
- [Chrome Developers Blog: Full Accessibility Tree in Chrome DevTools](https://developer.chrome.com/blog/full-accessibility-tree)
- [arXiv:2609.02309 — Efficient GUI Agents: A Systems Survey of Observation, Memory, and Execution](https://arxiv.org/html/2609.02309v1)

## Tasks

- S: Define the KesherPageSnapshot compact text schema and in-memory uid -> locator/bbox lookup table shared across desktop and mobile. (done when: TypeScript and Rust types compile with unit tests validating compact indented serialization and bidirectional uid-to-locator resolution.)
- M: Implement the Electron desktop CDP collector fusing Accessibility.getFullAXTree and DOMSnapshot.captureSnapshot across main frames and out-of-process iframes. (done when: Electron test suite extracts merged AX+DOM snapshots across a page with nested cross-origin iframes and closed shadow roots in under 30 ms and under 3,000 tokens.)
- M: Implement the mobile WKWebView / Android WebView injected JS DOM+ARIA walker with computed accessible names, shadow DOM traversal, and viewport occlusion checks. (done when: iOS WKWebView and Android WebView test harnesses emit identical KesherPageSnapshot trees on complex SPAs with shadow DOM and occluded modals.)
- M: Build the Rust (WASM + native FFI) incremental subtree differ and adaptive token budgeter to collapse unchanged nodes and prioritize viewport controls. (done when: Benchmark suite verifies >= 70% token reduction on multi-step navigation via subtree hashing and enforces hard 3k/6k token ceilings without breaking interactive refs.)
- L: Build the on-demand Set-of-Mark (SoM) screenshot annotator and post-action verification loop for canvas, unlabeled icons, and failed click retries. (done when: Agent automatically triggers SoM screenshot overlay on an HTML5 canvas app and recovers from an intercepted click within 1 retry without leaking DOM overlay nodes.)

## Language and weight

- **Desktop Chromium / Electron Grounding Collector (`Accessibility.getFullAXTree` + Pruned Interactive DOM)**: **TypeScript** running directly inside the Electron preload/CDP bridge (matching KesherAI's existing Chrome/Electron architecture). Extracting and pruning the AX tree + bounding boxes in-process takes < 15 ms per frame with zero IPC serialization overhead.
- **Cross-Platform Serializer, Token Budgeter & Layout Hash Cache**: **Rust** (or **TypeScript** shared module if keeping the browser bridge pure JS/TS). A Rust serializer (`serde_json` + `ahash`) cuts 400k-token raw CDP `getFullAXTree` JSON dumps down to ~400–2,500 tokens in < 2 ms without blocking the Electron main thread or mobile UI thread.
- **Mobile WebView Grounding Adapter (iOS `WKWebView` / Android `WebView`)**: **Swift** (iOS) & **Kotlin** (Android) injecting a lightweight, CSP-safe JavaScript DOM/ARIA walker (`evaluateJavaScript` / `evaluateJavascript`) alongside native `AccessibilityNodeInfo` / `UIAccessibility` bounds, because `WKWebView` on iOS does not expose Chrome DevTools Protocol (`getFullAXTree`).
- **On-Demand Set-of-Mark (SoM) Overlay Renderer**: **JavaScript / HTML5 Canvas** (offscreen or `pointer-events: none` overlay removed before click dispatch) + native image cropper (Rust `image` crate or platform bitmap APIs) triggered *only* when a target lacks semantic AX nodes (`<canvas>`, WebGL, custom SVG icons).
- **What to measure first**: (1) Median tokens per page and P95 extraction latency across 20 real-world sites (auth walls, SPAs, infinite feeds, iframes); (2) First-try click accuracy on Electron CDP vs. iOS `WKWebView` JS walker; (3) Step-by-step end-to-end latency with vs. without on-demand SoM screenshot fallback.
