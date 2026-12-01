# Live co-developer overlay on the…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#13 — Live Co-Developer Overlay on the Desktop: Frame, Cursor, Step Caption & Take-Over

## 1. Executive Summary
When an AI agent visibly controls apps on the user's desktop—whether as an interactive **co-developer** guiding or executing steps across a browser, IDE, or creative tool—trust depends on **legibility, human yield/take-over, and instant abort**. Without clear visual cues, automated mouse/keyboard actions feel like malware hijacking the screen; without yielding to human input or providing an out-of-band `Esc` kill switch, the user fights the cursor or risks unintended clicks.

Examining **Claude Computer Use**, **OpenAI Operator**, **Microsoft Copilot Vision (Highlights)**, and **ByteDance UI-TARS** reveals four complementary UX and safety mechanisms:
1. **Active Scope Frame + App Hiding/Scoping (Claude Computer Use & Copilot Vision):** Clearly frame the active screen/window boundary (`Sharing screen` / frame around shared content; hiding unrelated apps and keeping terminal output excluded from feedback loops in Claude background computer use) and prefer direct tools/APIs/CLI over GUI clicking whenever available.
2. **Takeover Mode, Watch Mode & Confirmation Gates (OpenAI Operator):** Pause automation and ask the human to take over for sensitive inputs (passwords, payments, high-stakes actions) without capturing sensitive keystrokes/screenshots during takeover, while offering a "Watch mode" on sensitive sites.
3. **On-Screen Visual Cues / Highlights (Copilot Vision Highlights):** Draw bounding highlights or step callouts directly over target UI elements so the user sees *where* and *why* the agent acts.
4. **Visual Grounding + System 1/2 Reasoning + One-Key Abort (UI-TARS & Claude Computer Use):** Separate visual perception/grounding (`click(x, y)`, `type`, `scroll`, `hotkey`) from high-level planning, yield when the user types/moves, and provide a single consumed `Esc` shortcut that immediately stops execution and restores control.

---

## 2. Competitor & System Analysis

### A. Claude Computer Use & Desktop Computer Use
* **Link:** [aitoolsreview.co.uk/insights/claude-background-computer-use](https://aitoolsreview.co.uk/insights/claude-background-computer-use)
* **How it shows & controls work:** Treats GUI screen control as the slowest/broadest fallback *after* connectors, MCP servers, bash/CLI, and browser tools. In macOS 15+ background computer use, it avoids hijacking the active pointer/keyboard when the user is typing, hides other visible apps during screen interaction (excluding the terminal to avoid visual feedback loops), downscales Retina captures (e.g., `3456×2234` → `~1372×887`), enforces a single-holder machine-wide computer-use lock per session, and provides a consumed `Esc` abort notification (`"Claude is using your computer · press Esc to stop"`).

### B. OpenAI Operator
* **Link:** [openai.com/index/introducing-operator/](https://openai.com/index/introducing-operator/)
* **How it shows & controls work:** Runs browser/computer tasks with an explicit **Takeover mode** (prompting the user to take over for logins/payment info and not screenshotting/collecting sensitive user entry during takeover), **Watch mode** (close supervision on sensitive sites), **User confirmations** before finalizing consequential actions (submitting orders, sending messages), and a dedicated **monitor model** that can pause suspicious task trajectories.

### C. Microsoft Copilot Vision (`Highlights` & Screen Sharing)
* **Link:** [datastudios.org/post/copilot-vision-now-available-on-windows-ai-that-understands-your-screen-in-real-time](https://www.datastudios.org/post/copilot-vision-now-available-on-windows-ai-that-understands-your-screen-in-real-time)
* **How it shows & controls work:** Shows an explicit active-sharing indicator while the session is active, drops screen visibility immediately when ended, and uses **Highlights** to outline or draw visual cues onto screen elements to guide what to click or inspect next.

### D. ByteDance UI-TARS (`UI-TARS` / `UI-TARS-1.5` / `UI-TARS-2` / `UI-TARS-desktop`)
* **Link:** [capacityglobal.com/news/article-openai-unveils-operator-a-browser-based-ai-agent-to-revolutionise-task-automation/](https://capacityglobal.com/news/article-openai-unveils-operator-a-browser-based-ai-agent-to-revolutionise-task-automation/)
* **How it works:** Combines visual perception/grounding (mapping screenshots to normalized/absolute coordinates for `click`, `double_click`, `right_click`, `drag`, `hotkey`, `scroll`, `type`) with System 1/2 planning and reflection, supporting a dedicated **grounding-only mode** that emits pure actions without extra reasoning overhead for fast UI execution.

---

## 3. What to Take and What to Leave for KesherAI

### What to Take
* **4-Part Co-Developer Overlay Anatomy:**
  1. **Active Scope Frame:** Subtle border around the target window/region so it is unmistakable which app is in scope.
  2. **Cursor & Target Highlight Ring:** Animated target box/ripple on the exact `(x, y)` UI element (plus a non-intrusive virtual/annotated cursor indicator during GUI steps) before clicking or typing.
  3. **Step Caption Pill:** Concise live caption (`Step 3/7: Opening Build Settings in Unreal / Clicking Apply`) plus short reasoning/goal summary.
  4. **Take-Over & Kill Controls:** Prominent **Take Over** button (pauses agent, yields input, switches to human guidance or masked sensitive-input mode) + **Stop (`Esc`)** button.
* **Tool-Hierarchy Fallback:** Prefer direct APIs/MCP/CLI/DOM tools first; use screenshot + grounding GUI actions only when no programmatic tool exists.
* **Human-Yield & Consumed `Esc` Abort:** Pause or yield when the user intervenes, and bind `Esc` globally to cancel the active step immediately.

### What to Leave
* **Leave out Full-Screen Unattended GUI Hijacking by Default:** Do not lock out the user's desktop or click/type blindly on sensitive password/financial/auth screens without Take-Over pause.
* **Leave out Verbose Chain-of-Thought Inside the Live Step Caption:** Keep the overlay caption crisp (`<12` words) so it never obscures the UI underneath; store full reasoning traces in the Task Inbox / chat log.

---

## 4. Concrete Plan for KesherAI

1. **Build a Click-Through Transparent Overlay Window (`OverlayController`):**
   Create an always-on-top, click-through (`WS_EX_TRANSPARENT` / platform equivalent) overlay synced to the target window bounds, rendering the **Active Scope Frame**, **Target Bounding Box / Ripple**, and **Step Caption Pill** without stealing focus from the target app.
2. **Implement Visual Grounding + Coordinate Scaling Pipeline:**
   Capture the target window/display, scale coordinates accurately across DPI/Retina displays, and run a fast grounding model (or `UI-TARS`-style grounding prompt) to output `(x, y, action, label)` with confidence scores.
3. **Add `Take Over`, `Watch Mode`, and Risk Confirmation Gates:**
   Automatically trigger **Take-Over Pause** on login/credential/payment contexts or destructive actions (`submit`, `delete`, `push/deploy`), pausing screenshot logging/action execution until the user clicks **Resume / Done** or **Take Over Manually**.
4. **Wire Global `Esc` Abort & Human-Input Yield:**
   Register a global `Esc` hotkey that immediately halts the running GUI/agent step and clears overlay cues, plus an optional "Yield on human pointer/key activity" toggle for collaborative co-developer mode.

---

## 5. Language and weight
* **Rust (Desktop Overlay Window, Global Esc/Hotkey Hook & OS Input/Screenshot Injector):** ~15–25 MB RSS, click-through transparent borderless overlay window, low-latency global `Esc` abort hook (consumed before reaching target apps to resist prompt injection), and native Windows/macOS/Linux screen/input drivers.
* **TypeScript + React (Step Caption HUD, Target Bounding Ring & Take-Over Banner):** Renders animated target highlights, current action caption, confidence/safety badge, and instant "Take Over / Pause / Abort" controls at 60 FPS.
* **What to measure first:** End-to-end visual action-step latency (screenshot → grounding model → highlight/cursor cue → input/confirmation, target <800 ms) and `Esc` abort response time (<50 ms) without racing human pointer/keyboard input.

### Public Sources Named
* AI Tools Review — Claude's Background Computer Use, Explained (Sept 2026) ([aitoolsreview.co.uk/insights/claude-background-computer-use](https://aitoolsreview.co.uk/insights/claude-background-computer-use))
* OpenAI — Introducing Operator (Jan 2025) ([openai.com/index/introducing-operator/](https://openai.com/index/introducing-operator/))
* Data Studios — Copilot Vision & Highlights on Windows (June 2025) ([datastudios.org/post/copilot-vision-now-available-on-windows-ai-that-understands-your-screen-in-real-time](https://www.datastudios.org/post/copilot-vision-now-available-on-windows-ai-that-understands-your-screen-in-real-time))
* Capacity — Browser & GUI Agent Automation Overview ([capacityglobal.com/news/article-openai-unveils-operator-a-browser-based-ai-agent-to-revolutionise-task-automation/](https://capacityglobal.com/news/article-openai-unveils-operator-a-browser-based-ai-agent-to-revolutionise-task-automation/))

Tasks:
M — Build click-through transparent desktop overlay rendering Active Scope Frame, Target Bounding Box, Step Caption Pill, and Take-Over/Stop controls — How to check it is done: Overlay highlights target UI coordinates, displays current step caption, and lets the user click Take Over or Stop without blocking clicks on underlying apps.
M — Implement DPI-aware screenshot capture and visual GUI grounding action parser — How to check it is done: Grounding pipeline maps actions accurately to high-DPI/scaled display coordinates and logs action confidence before execution.
S — Add Take-Over pause mode and confirmation prompts for sensitive/destructive UI actions — How to check it is done: Sensitive flows (auth/payment/submit) pause automation and prompt the user to take over before any input is sent.
S — Wire global Esc abort hotkey and human-input yield detection — How to check it is done: Pressing Esc halts active GUI automation in under 50 ms and clears overlay highlights cleanly.

## Sources

- [Claude's Background Computer Use, Explained - AI Tools Review](https://aitoolsreview.co.uk/insights/claude-background-computer-use)
- [Introducing Operator - OpenAI](https://openai.com/index/introducing-operator/)
- [Copilot Vision & Highlights on Windows - Data Studios](https://www.datastudios.org/post/copilot-vision-now-available-on-windows-ai-that-understands-your-screen-in-real-time)
- [Browser & GUI Agent Automation Overview - Capacity](https://capacityglobal.com/news/article-openai-unveils-operator-a-browser-based-ai-agent-to-revolutionise-task-automation/)

## Tasks

- M: Build click-through transparent desktop overlay rendering Active Scope Frame, Target Bounding Box, Step Caption Pill, and Take-Over/Stop controls. (done when: Overlay highlights target UI coordinates, displays current step caption, and lets the user click Take Over or Stop without blocking clicks on underlying apps.)
- M: Implement DPI-aware screenshot capture and visual GUI grounding action parser. (done when: Grounding pipeline maps actions accurately to high-DPI/scaled display coordinates and logs action confidence before execution.)
- S: Add Take-Over pause mode and confirmation prompts for sensitive/destructive UI actions. (done when: Sensitive flows (auth/payment/submit) pause automation and prompt the user to take over before any input is sent.)
- S: Wire global Esc abort hotkey and human-input yield detection. (done when: Pressing Esc halts active GUI automation in under 50 ms and clears overlay highlights cleanly.)

## Language and weight

- **Rust (Desktop Overlay Window, Global Esc/Hotkey Hook & OS Input/Screenshot Injector):** ~15–25 MB RSS, click-through transparent borderless overlay window, low-latency global `Esc` abort hook (consumed before reaching target apps to resist prompt injection), and native Windows/macOS/Linux screen/input drivers.
- **TypeScript + React (Step Caption HUD, Target Bounding Ring & Take-Over Banner):** Renders animated target highlights, current action caption, confidence/safety badge, and instant "Take Over / Pause / Abort" controls at 60 FPS.
- **What to measure first:** End-to-end visual action-step latency (screenshot → grounding model → highlight/cursor cue → input/confirmation, target <800 ms) and `Esc` abort response time (<50 ms) without racing human pointer/keyboard input.
