# design principles

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#30: UI/UX Design Principles for a Local-First Bilingual AI App

### Executive Summary
Designing KesherAI requires unifying **nine functional surfaces** (Chat, Task Inbox with Agents, Research Library, PC Health/Disk Manager, Remote Control, Editors, Travel, Model Manager, and Built-in Browser) across **desktop and 390px phone** form factors and **Hebrew RTL + English LTR** writing directions—while guaranteeing that **every page is also directly operable inside the chat stream**.

---

### 1. Core Design Principles & What Competitors Do

1. **Dual-Surface Component Symmetry ("Every Page Inside Chat")**
   * **What Competitors Do:** [OpenAI / MCP Generative UI Patterns (Big Human, 2026)](https://www.bighuman.com/blog/generative-ui) and [Zeeframes (2026)](https://zeeframes.com/insights/generative-ui-2026-interfaces-that-build-themselves-around-each-user) standardize declarative UI cards hydrated by tool payloads inside the chat stream, while [Deska (2026)](https://deska.dev/blog/electron-vs-tauri-2026) lets conversational prompts open and dock full workspace panes.
   * **What to Take:** Every KesherAI module implements a single React/container-query component supporting `mode="inline"` (interactive card inside chat bubbles, `max-height: 440px`, with `↗ Open Full Page`) and `mode="page"` (full-screen workbench with `💬 Discuss in Chat`).
   * **What to Leave:** Arbitrary raw-HTML iframe generation inside chat, which breaks dark-mode contrast tokens and Hebrew RTL text alignment.

2. **Attention-First Human-in-the-Loop Agency**
   * **What Competitors Do:** [AgentsRoom (2026)](https://agentsroom.dev/multi-agent-dashboard) pins *Waiting on Human Input* ahead of *Running* and *Idle* tasks; [Cherry Studio (2026)](https://codersera.com/blog/cherry-studio-complete-guide-2026/) uses a persistent floating task capsule; [Msty Studio (2026)](https://msty.ai/) enforces bounded step-by-step approval gates across desktop and mobile.
   * **What to Take:** Surface blocked agent approvals at the top of the Task Inbox and as inline action cards in chat; show a non-intrusive floating progress pill when background agents run.
   * **What to Leave:** Unbounded multi-pane terminal grids that break down on a 390px phone screen.

3. **Zero-Friction Bidirectional RTL/LTR Engineering**
   * **What Competitors Do:** [W3C Internationalization Guidelines](https://www.w3.org/International/questions/qa-html-dir.html), [mispel/ux RTL Guide (2026)](https://www.mispel-ux.com/rtl/), and [NisAI Tailwind v4 RTL Guide (2026)](https://nisai.dev/guides/tailwind-shadcn-rtl) enforce logical CSS properties (`margin-inline-start`, `padding-inline-end`, `inset-inline-start`) and script isolation.
   * **What to Take:** Ban physical directional utilities (`ml-`, `mr-`, `left-`, `right-`) via linter rules; apply `dir="auto"` on user/assistant text blocks and wrap inline English code/model names (`Qwen3.8-27B`, file paths) inside `<bdi>` tags so Hebrew punctuation never flips. Pair **Heebo** (Hebrew) + **Inter** (Latin) + **JetBrains Mono** (metrics/code).
   * **What to Leave:** Separate RTL/LTR stylesheets or manual mirror overrides that drift out of sync.

4. **Layered OLED-Safe Dark Theme & Progressive Disclosure**
   * **What Competitors Do:** [CapiProduct Dark Mode UX (2026)](https://www.capiproduct.com/post/dark-mode-ux-benefits-challenges-and-best-practices-for-2026) and [UX Design Institute (2026)](https://www.uxdesigninstitute.com/blog/ux-design-principles-2026/) emphasize scan-first hierarchy, WCAG AAA contrast without pure-black halation, and visible system status.
   * **What to Take:** Use deep charcoal-slate (`#0D1015`) base canvas, elevated card surfaces (`#151A22`) separated by `1px solid #242C38` hairline borders, `#F1F5F9` primary text, and semantic status accents (emerald for VRAM-fit/healthy, amber for human approval, rose for RAM spillover).
   * **What to Leave:** Pure `#000000` backgrounds (which cause OLED smearing) and relying on color alone without icons/labels.

5. **Thumb-Zone Mobile Ergonomics (390px) & Desktop Split-Inspector**
   * **What Competitors Do:** [Open WebUI (2026)](https://docs.openwebui.com/alternatives/anythingllm/) and [Anima UX Principles (2026)](https://animaapp.com/blog/ai-design-en/ux-basics-2026/) prioritize >= 44px touch targets, bottom-anchored composers, and responsive drawers.
   * **What to Take:** On 390px mobile, anchor a 4-tab bottom bar (*Chat*, *Inbox*, *Library*, *More* sheet) beneath the prompt composer; on desktop, use a 56px start-rail + collapsible drawer + optional `inline-end` split inspector so users can inspect an expanded module alongside live chat.
   * **What to Leave:** Desktop-only Electron chrome that hides settings or model controls on mobile.

---

### 2. Concrete Plan for KesherAI
1. **Define Design Tokens & RTL Linting:** Create a single CSS `@theme` token file for the layered dark palette and typography (`Heebo`, `Inter`, `JetBrains Mono`), and enable Stylelint/ESLint rules banning physical `left`/`right` properties.
2. **Build the Dual-Form-Factor `<AppShell>`:** Implement the 56px start-rail + split-inspector for desktop (`>= 1024px`) and the single-column + bottom-sheet navigation for `390px` viewports.
3. **Implement `<WidgetCard>` Dual-Mode Registry:** Standardize the `mode="inline" | "page"` React prop contract using CSS container queries (`@container`) so every domain tool renders seamlessly inside chat bubbles and full-page routes against the same SQLite/Zustand store.
4. **Enforce Mixed-Script `<bdi>` & `dir="auto"` Sanitizers:** Wrap markdown/chat text renderers with automatic script-direction detection and `<bdi>` isolation for paths, URLs, and code spans.
5. **Validate with Visual Regression Matrix:** Snapshot all 9 modules in 4 states (`Desktop LTR`, `Desktop RTL`, `390px LTR`, `390px RTL`) in both `inline` and `page` modes.

---

### 3. Language & Runtime per Component
* **UI & Design System:** **TypeScript + React 19 + Tailwind CSS v4** — native logical CSS utilities (`ms-*`, `pe-*`, `start-*`) and `@container` queries allow a single component definition to adapt between a 390px inline chat card and a full desktop workbench.
* **App Container:** **Rust + Tauri v2** — uses OS native WebViews (~40–80 MB RAM vs. 400+ MB in Electron), preserving system memory for local LLMs while supporting desktop and mobile targets.

## Sources

- [Big Human — Generative UI: Designing AI-Native Interfaces & Chat UX (2026)](https://www.bighuman.com/blog/generative-ui)
- [Zeeframes — Generative UI 2026: Interfaces That Build Themselves Around Each User](https://zeeframes.com/insights/generative-ui-2026-interfaces-that-build-themselves-around-each-user)
- [AgentsRoom — Multi-Agent Dashboard for Vibe Coding (2026)](https://agentsroom.dev/multi-agent-dashboard)
- [Codersera — Cherry Studio Complete Guide (2026)](https://codersera.com/blog/cherry-studio-complete-guide-2026/)
- [Msty — Private AI Workspace & Bounded Agents](https://msty.ai/)
- [Deska — Electron vs Tauri in 2026](https://deska.dev/blog/electron-vs-tauri-2026)
- [W3C Internationalization — Structural markup and right-to-left text in HTML](https://www.w3.org/International/questions/qa-html-dir.html)
- [mispel/ux — RTL Design & Accessibility Guide in Hebrew (2026)](https://www.mispel-ux.com/rtl/)
- [NisAI — Tailwind v4 + shadcn/ui Design System in Hebrew RTL (2026)](https://nisai.dev/guides/tailwind-shadcn-rtl)
- [CapiProduct — Dark Mode UX Best Practices for 2026](https://www.capiproduct.com/post/dark-mode-ux-benefits-challenges-and-best-practices-for-2026)
- [UX Design Institute — 7 Fundamental UX Design Principles in 2026](https://www.uxdesigninstitute.com/blog/ux-design-principles-2026/)
- [Anima — User Experience Basics: 10 UX Principles and Process (2026)](https://animaapp.com/blog/ai-design-en/ux-basics-2026/)

## Tasks

- S: Define layered dark-mode tokens, Heebo/Inter/JetBrains Mono font stack, and Tailwind v4 logical-property RTL/LTR lint rules. (done when: Theme CSS file compiles with zero physical left/right rules and passes WCAG AAA contrast checks.)
- M: Build the dual-form-factor AppShell and WidgetCard container-query wrapper supporting mode="inline" and mode="page". (done when: AppShell renders cleanly at 1280x800 and 390x844 in both dir=ltr and dir=rtl with working inline-to-page expansion.)
- S: Implement automatic dir="auto" and <bdi> script isolation across chat bubbles, editors, and tables. (done when: Hebrew sentences containing English code paths and model names render without punctuation reversal in Playwright tests.)

## Language and weight

UI Shell & Layout Engine: TypeScript + React 19 + Tailwind CSS v4 (zero-runtime CSS logical variables, ~40MB idle Tauri WebView RAM vs 400MB+ Electron; measure First Contentful Paint and RTL layout shift CLS < 0.01). Native System & GPU Telemetry: Rust (`nvml-wrapper`, `sysinfo`) running in < 5MB RAM with sub-millisecond polling; measure IPC serialization overhead (< 1ms per frame).
