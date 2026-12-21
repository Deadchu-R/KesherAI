# DeskDive as a KesherAI side app (design, 21.12; task r-20261221-24, re-add of r-20261218-16)

**Status: design only. Build nothing until the DeskDive Windows trial passes (Roee's check on a real PC).** Nothing in
this repo mentions DeskDive before this file, so the trial's facts (what it controls, how it pauses) are written here
as requirements to confirm against the trial, not as a description of code that exists.

## What it is
DeskDive is a desktop driver: it sees the screen, clicks and types, and is driven by a model through an MCP server.
It becomes an **optional side app**: installed from Kesher's apps/plugins page, never bundled in core, removable
without a trace. Core only knows "an MCP server named `deskdive` is installed and enabled".

## Decisions
1. **Not core.** Lives as a side app (own folder and process, like `plugins/*`; installed through Kesher's installer,
   with the install download asked first, per AGENTS.md). Core gains no DeskDive code, only the generic hooks below.
2. **Any provider can drive it.** The only interface is its MCP server (stdio, started by Kesher). Cloud models and
   local ones (Ollama) use the same tool list through the existing MCP area system. Tools are plain and few
   (`screenshot`, `click`, `type`, `key`, `scroll`, `list_windows`, `focus_window`), with text results, so a small local
   model can use them; a screenshot is only returned to a provider that has vision, otherwise the window/UIA text tree.
3. **Own area, off by default.** MCP area `deskdive` in the existing area table next to `computer` (off, every call
   asks). It reuses the 0.6.667 `classifyDesktopTakeover` check (sign-in, payment, password/card controls, final
   buttons; Hebrew and English) and the per-app safety tiers (browsers view-only, terminals/file managers/IDEs
   click-only). DeskDive's own rules can only be **stricter** than Kesher's, never looser.
4. **Pause on mouse touch (kept).** If the user moves the real mouse or presses a key while a run is going, DeskDive
   stops sending input at once and reports `paused: user`. It resumes only by an explicit tap (computer or phone), never
   by a timer. Kesher shows the same state in the agent overlay bar (`kind: "deskdive"`, orange frame).
5. **Local approval for destructive actions (kept).** Destructive = delete/overwrite files, send/submit/pay, close
   unsaved work, change system/security settings, install. The approval is a Kesher approval card shown **on the
   computer** (a modal window DeskDive cannot click) and mirrored on the phone/watch. A model can never approve its own
   action: the approval path has no MCP tool, and DeskDive refuses to click the approval window (window blocklist).
   Unanswered approvals time out as "no". Nothing in this design may weaken the Safety rules in AGENTS.md.
6. **Works in remote from the phone.** The phone already has the remote-desktop page and the take-over card
   (`monitorOfWindow`, `remoteDesktop.defaultMonitor`). DeskDive runs on the computer; the phone gets: status
   (running/paused/waiting for approval), the approval card, Pause/Stop, and the screenshot stream through the
   existing remote channel. The phone never talks to DeskDive directly: it goes phone -> Kesher server -> MCP.
   Hebrew/English and RTL per `docs/rules/web.md`; 44 px targets.
7. **Audit.** Every DeskDive call is logged in the existing MCP call log with the window title (no typed text for
   password fields) so Roee can see what ran.

## Generic hooks core needs (the only core change)
- `side apps` registry entry: id, install source, MCP command, area name, version, enabled. (Check first whether the
  plugin/mini-app registry already fits; extend it rather than add a second one.)
- Agent overlay run kind `deskdive` with `paused` / `waiting` states (the overlay already has `computer`).
- A window blocklist the MCP host can enforce for any side app (Kesher's own approval and settings windows).

## Out of scope
macOS/Linux, running without a user session (locked screen), driving the phone, and anything that bypasses the
approval card.

## Open questions for Roee (after the trial)
- Did the trial's pause-on-touch also catch the keyboard? Latency from touch to stop?
- Which transport does the trial's MCP server use, and does it need admin rights?
- Is UIA text enough for small local models, or does DeskDive also need its own OCR?

## Board and tasks
Board: `tools/design/scenarios/deskdive.json` (ids `DeskDiveInstall`, `DeskDiveRunning`, `DeskDiveApproval`;
Hebrew and English, phone 390 and desktop 1280). Tasks: WORK_LIST "DeskDive side app" section. Order: design boards
approved -> side-app registry -> MCP server wrapper + area -> pause and approval -> phone remote card -> tests.
