# Cross-host verification checklist — MCP Apps view (1-day suite)

Task: run the 1-day cross-host verification suite against **Claude custom connector**, **ChatGPT Developer Mode**, and the **Sunpeak / MCPJam inspector**, for the tool view KesherAI renders in chat (`apps/web/src/McpAppView.tsx`, MCP Apps protocol 2026-01-26, research: `#/research/gemini-2026-12-03-mcp-apps-and-side-panel-iframe`, `docs/RESEARCH_LOG.md` F15).

How to run: for each host below, open KesherAI's MCP server in that host, call a tool that returns a `ui://` view, and walk the matrix. Log **PASS/FAIL + screenshot file name** in each cell. Screenshots go in `docs/verification/2026-12-07/<host>/<cell>.png`.

Hosts:

| # | Host | How KesherAI's server is attached |
|---|------|-----------------------------------|
| H1 | Claude custom connector | Claude settings → connectors → custom connector pointing at KesherAI's MCP endpoint |
| H2 | ChatGPT Developer Mode | ChatGPT settings → connectors → Developer Mode → add KesherAI's MCP server |
| H3 | Sunpeak / MCPJam inspector | Sunpeak (sunpeak.ai) or MCPJam pointed at KesherAI's MCP server URL |

Devices: **mobile** = 390 px wide phone view (or phone browser), **desktop** = 1280 px computer browser / desktop app.

Matrix — every cell needs a verdict and a screenshot:

| View mode | Host | Device | Pass criteria | Result | Screenshot |
|-----------|------|--------|---------------|--------|------------|
| inline | H1 Claude | desktop | View renders under the tool step inside the message, sandboxed (`sandbox="allow-scripts"`), height 60–800 px from `ui/notifications/size-changed`; `ui/initialize` answered with protocolVersion 2026-01-26 and hostContext | | |
| inline | H1 Claude | mobile 390 px | Same as above, no horizontal scroll at 390 px, view width fits the card | | |
| inline | H2 ChatGPT | desktop | Same as H1 desktop | | |
| inline | H2 ChatGPT | mobile 390 px | Same as H1 mobile | | |
| inline | H3 Sunpeak/MCPJam | desktop | Same as H1 desktop | | |
| inline | H3 Sunpeak/MCPJam | mobile 390 px | Same as H1 mobile | | |
| fullscreen | H1 Claude | desktop | `ui/request-display-mode` answered with `fullscreen` and the view opens fullscreen/pip; today the host answers only `inline` (known gap, RESEARCH_LOG F15) — FAIL expected until implemented | | |
| fullscreen | H1 Claude | mobile 390 px | Same, fullscreen on phone | | |
| fullscreen | H2 ChatGPT | desktop | Same as H1 desktop | | |
| fullscreen | H2 ChatGPT | mobile 390 px | Same as H1 mobile | | |
| fullscreen | H3 Sunpeak/MCPJam | desktop | Same as H1 desktop | | |
| fullscreen | H3 Sunpeak/MCPJam | mobile 390 px | Same as H1 mobile | | |
| dark mode | H1 Claude | desktop | With OS/app dark theme, hostContext.theme = "dark" and the view inherits dark CSS tokens (Claude/MCP theme variables); readable contrast | | |
| dark mode | H1 Claude | mobile 390 px | Same on phone | | |
| dark mode | H2 ChatGPT | desktop | Same | | |
| dark mode | H2 ChatGPT | mobile 390 px | Same | | |
| dark mode | H3 Sunpeak/MCPJam | desktop | Same | | |
| dark mode | H3 Sunpeak/MCPJam | mobile 390 px | Same | | |
| RTL (Hebrew locale) | H1 Claude | desktop | locale he-IL in hostContext; view renders right-to-left, RTL CSS variables injected, no mirrored/broken layout | | |
| RTL (Hebrew locale) | H1 Claude | mobile 390 px | Same on phone | | |
| RTL (Hebrew locale) | H2 ChatGPT | desktop | Same | | |
| RTL (Hebrew locale) | H2 ChatGPT | mobile 390 px | Same | | |
| RTL (Hebrew locale) | H3 Sunpeak/MCPJam | desktop | Same | | |
| RTL (Hebrew locale) | H3 Sunpeak/MCPJam | mobile 390 px | Same | | |

Cross-host protocol checks (once per host, log PASS/FAIL + screenshot of the message log):

| Check | Pass criteria | H1 | H2 | H3 |
|-------|---------------|----|----|----|
| `ui/initialize` handshake | View receives hostInfo/hostCapabilities/hostContext; KesherAI then sends `ui/notifications/tool-input` + `tool-result` after `ui/notifications/initialized` | | | |
| `tools/call` from the view | Read-only tool executes via `/api/mcp/servers/:id/app-call`; a non-read-only tool asks the person in the chat first (confirm dialog) | | | |
| `ui/open-link` | Only `https://` links accepted (no user:password); asks the person first (once per connector and site per session); opens in the browser; http/other schemes rejected with an error |
| `_meta.ui.csp` | `fetch()`/WebSocket only to `connectDomains`, loads only from `resourceDomains`, `<iframe>` only to `frameDomains` (none declared: `frame-src 'none'`); anything else fails with a CSP violation in the frame's console | | | |
| `ui/message` | Text lands in the message box (person sends it), max 4000 chars | | | |
| `ui/request-display-mode` | Answered per availableDisplayModes (today: `inline` only — known gap) | | | |
| CSP enforcement | View's CSP meta limits connect/resource to the server's named domains; no outside requests in the network log | | | |
| Teardown | On unmount KesherAI sends `ui/resource-teardown` | | | |

Known gaps entering this run (from `docs/RESEARCH_LOG.md` F15 "Stopped at"): no fullscreen/pip display modes; `ui/update-model-context` acknowledged but not forwarded to the model; not yet tried against a real MCP App server on the PC. Cells above that depend on those count as FAIL until the feature lands.

Summary (fill at the end of the 1-day run): totals PASS/FAIL per host and per view mode, and the list of gaps that became tasks.
