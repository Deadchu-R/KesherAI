# KesherAI 0a: host KesherAI's own design…

Source: Gemini, sent through KesherAI's Gemini connector on 2026-12-01.

# KesherAI#36 — Hosting KesherAI's Own Design Doc on the Hub Website with MCP & External-Model Link Access

## 1. Executive Summary
Hosting **KesherAI's own living design doc** directly on the **hub website** as an **infinite canvas of screen boards** (spanning desktop and phone viewports, grouped by product area, with **`newest`** markers and **comments**) — simultaneously **readable by outside models (such as Gemini) via link** and **editable by agents through KesherAI's MCP** (`add`, `replace`, `move` boards, `comment`, `mark newest`) — turns KesherAI's design specification from static Markdown files into an **inspectable, versioned, agent-writable design system hub**.

Comparing existing tools across canvas MCPs, whiteboards, and design platforms (**tldraw MCP**, **Excalidraw MCP & `mcp_excalidraw`**, and **Figma MCP Server**) shows why a custom **Hub-native Canvas + MCP + Link-Readable API** is the right architecture for KesherAI:
1. **External models (like Gemini) read links best when backed by clean, fetchable HTML + structured JSON/Markdown representations** (plus deterministic anchor URLs per board/area and a "Newest" filter view), rather than hiding board state exclusively inside a client-only browser memory.
2. **Agents edit canvases reliably when MCP tools operate on explicit IDs, area groupings, atomic patches, and post-write visual/state verification** (e.g., `add_board`, `replace_board`, `move_board`, `set_newest`, `add_comment`, `get_board`, `render_board_png`), rather than requiring manual drag-and-drop or blind one-shot overwrites.
3. **Desktop + 390px phone ergonomics require pairing the infinite pan/zoom canvas** (area clusters + desktop/390px screen frames + `newest` ribbons + comment pins) with a **mobile/list/area switcher and comment drawer** so phone users can browse boards, spot `newest` updates, and leave comments without fighting tiny pinch-zoom hit targets.

---

## 2. Competitor & Ecosystem Analysis

### A. `tldraw` MCP (`mcp.tldraw.com`)
* **Link:** [mcp.tldraw.com](https://mcp.tldraw.com/)
* **What it does:** Connects AI clients (Claude Code, Claude Desktop, Cursor, VS Code, Gemini CLI, Antigravity, Codex CLI) to tldraw canvases via Streamable HTTP MCP. Supports listing files/pages, creating/updating/moving/deleting shapes and groups, connecting shapes with arrows, layout helpers, and rendering PNG screenshots so agents can visually inspect what they drew.
* **Limitation for KesherAI:** Generic whiteboard shapes rather than domain-typed **Screen Boards** carrying desktop + 390px phone specs, product area metadata, explicit `newest` state, and first-class comment threads.

### B. `yctimlin/mcp_excalidraw` (Element-Level Canvas MCP & CLI)
* **Link:** [github.com/yctimlin/mcp_excalidraw](https://github.com/yctimlin/mcp_excalidraw)
* **What it does:** Provides element-level CRUD, multi-op `apply` patches, layout alignment/grouping, `.excalidraw` / `.excalidraw.md` repo persistence, viewport/camera control, and headless PNG/SVG rendering (`screenshot` / `render`) so agents can iterate visually.
* **Limitation for KesherAI:** Focused on sketch diagrams and whiteboards rather than structured multi-viewport screen boards (`desktop` + `390px`), `newest` markers, and link-accessible design documentation.

### C. Figma MCP Server (`mcp.figma.com/mcp`)
* **Link:** [help.figma.com/hc/en-us/articles/32132100833559-Guide-to-the-Figma-MCP-server](https://help.figma.com/hc/en-us/articles/32132100833559-Guide-to-the-Figma-MCP-server)
* **What it does:** Strongest reference for **link-driven agent workflows** and **comment inspection**: users copy a file or layer URL and paste it into their agent prompt to target specific frames/layers, read unresolved/unread comment threads (with canvas coordinates, attached layers, replies, and temporary image URLs), write native components/frames/variables (`use_figma`), and export PNG/SVG/PDF renders for up to 20 nodes per call.
* **Limitation for KesherAI:** Proprietary cloud SaaS requiring paid seats for canvas writes and not an open-source, self-hosted design board inside KesherAI's own hub.

---

## 3. What to Take and What to Leave for KesherAI

### What to Take
* **Deep-Linkable Board & Area URLs + Dual Read Views (`mcp_excalidraw` + Figma link pattern):** Give every area (`#area-chat`, `#area-inbox`, `#area-disk`, etc.), screen board (`/design/boards/<boardId>`), and "Newest" feed (`/design/newest`) a canonical hub URL that serves both the interactive canvas and a clean server-rendered HTML + Markdown/JSON summary so external models (like Gemini) given a link can immediately read board specs, layout notes, `newest` status, and comments.
* **Explicit Board/Area/Comment/Newest MCP Toolset (`mcp.tldraw.com` + `mcp_excalidraw` patch pattern):** Expose deterministic MCP tools—`list_areas`, `get_board`, `add_board`, `replace_board`, `move_board`, `mark_newest`, `add_comment`, `resolve_comment`, and `render_board_preview`—with optimistic version/revision checks and automatic area-grid placement so boards do not overlap.
* **Visual & Structural Verification After Edits (`mcp_excalidraw`):** Support headless PNG/SVG board rendering alongside structured JSON board state so agents and reviewers can inspect both desktop (`1440px`) and `390px` phone screen boards.

### What to Leave
* **Leave out Requiring a Browser/WebSocket Session Just to Read Board Links:** If board data only lives inside a browser client state or ephemeral WebSocket, external link readers (like Gemini) will miss updates or see stale snapshots. Persist all board/area/comment/newest state in durable storage on the hub.
* **Leave out Unbounded Overwrites Without Revision/Audit Trails:** Every `replace_board`, `move_board`, or `mark_newest` call should record an `updated_at` timestamp, `actor` (`claude`, `gemini`, `opencode`, `human`), and revision number so changes are traceable in the hub and Git/JSON exports.

---

## 4. Concrete Plan for KesherAI

1. **Design the Hub Design-Doc Data Model (`Area`, `ScreenBoard`, `BoardComment`, `BoardRevision`):**
   Store each screen board with `id`, `area_id` (e.g., `chat`, `task_inbox`, `research`, `pc_health`, `remote_control`, `editors`, `travel`, `models`, `canvas_hub`), `title`, `slug`, `x`, `y`, `width`, `height`, `viewports` (`desktop` + `mobile_390`), `html`/`svg`/component snapshot or design spec, `is_newest` (`boolean` + `marked_newest_at`), `status` (`draft`, `in_review`, `approved`), and nested `comments` (`author`, `body`, `pin_x`, `pin_y`, `viewport`, `resolved`, `created_at`).
2. **Build the Link-Readable Hub Pages & Canonical Routes:**
   Serve `/design` (infinite canvas + area clusters + `Newest` filter + comment drawer), `/design/newest` (highlighted `newest` boards across areas), and `/design/board/:id` (focused board view + direct anchor links) with clean semantic HTML, readable text structure, and a `?format=md` / `?format=json` companion view so outside models (like Gemini) opening a link can parse every board, area grouping, `newest` marker, and comment cleanly.
3. **Implement KesherAI's Design-Doc MCP Server (`kesher-design-mcp`):**
   Expose typed MCP tools over Streamable HTTP (for remote/agent clients) and stdio (for local CLI agents):
   * `list_design_boards` (filter by `area`, `newest_only`, `query`)
   * `get_design_board` (returns full board spec, coordinates, `newest` status, and comments)
   * `add_design_board` (creates a board in an area, auto-placing in a non-overlapping slot if `x`/`y` are omitted, and optionally sets `newest`)
   * `replace_design_board` (replaces screen content/spec/viewports while incrementing `revision` and logging a diff summary)
   * `move_design_board` (moves a board's `(x, y)` coordinates or reassigns `area_id` with collision/snap options)
   * `mark_design_board_newest` (sets or clears `newest` flag and updates `marked_newest_at` timestamp)
   * `add_design_comment` / `resolve_design_comment` (adds or resolves review comments, optionally pinned to `desktop` or `mobile_390` coordinates)
4. **Build the Desktop + 390px Phone Canvas & Comment UI:**
   Render area cluster headers (`#area-...`) on a pan/zoom canvas with `NEWEST` badges, `Desktop` + `390px` preview frames, and comment pins; on `390px` mobile screens, provide a quick Area & `Newest` jump bar plus a bottom-sheet board/comment inspector so mobile review is effortless.
5. **Add Bidirectional Sync / Export Between Hub Canvas & Repo Artifacts:**
   Allow exporting board snapshots/specs to `.json` / `.md` / `.png` in the repo so KesherAI's open-source codebase and hub stay aligned.

---

## 5. Language and Runtime Suitability

| Component | Recommended Language / Runtime | Rationale |
| :--- | :--- | :--- |
| **Hub Design-Doc API, Link Renderer & MCP Server** | **TypeScript (Node.js 22+)** | Shares board/area/comment types with KesherAI's UI, serves fast link-readable HTML/JSON/Markdown routes, and implements Streamable HTTP + stdio MCP tools cleanly. |
| **Board Storage, `Newest` Index & Comment Threads** | **SQLite (WAL mode)** | Zero-overhead local-first persistence on the hub with fast indexed queries by `area_id`, `is_newest`, and `board_id`. |
| **Infinite Canvas, `390px` Mobile Inspector & Comment UI** | **TypeScript + React + CSS Logical Properties (`dir="auto"`)** | Supports Hebrew RTL + English LTR, responsive `390px` mobile sheets alongside desktop pan/zoom boards, and inline comment threads. |

---

## Public Sources Named
1. **tldraw MCP Documentation (`mcp.tldraw.com`)** — [mcp.tldraw.com](https://mcp.tldraw.com/)
2. **`yctimlin/mcp_excalidraw` — Element-Level Excalidraw MCP Server & CLI** — [github.com/yctimlin/mcp_excalidraw](https://github.com/yctimlin/mcp_excalidraw)
3. **Figma Help — Guide to the Figma MCP Server** — [help.figma.com/hc/en-us/articles/32132100833559-Guide-to-the-Figma-MCP-server](https://help.figma.com/hc/en-us/articles/32132100833559-Guide-to-the-Figma-MCP-server)

Tasks: [M] Design SQLite schema and REST/HTML/Markdown routes for areas, screen boards (desktop + 390px), newest markers, and comments with link-readable board/area/newest URLs; [L] Implement KesherAI's design-doc MCP server with add_design_board, replace_design_board, move_design_board, mark_design_board_newest, list_design_boards, get_design_board, and comment tools; [L] Build the interactive infinite canvas grouped by area with newest badges, comments, and responsive desktop + 390px mobile views; [S] Add repo/Markdown/JSON export so board updates can be snapshotted and verified cleanly.

## Sources

- [tldraw MCP](https://mcp.tldraw.com/)
- [yctimlin/mcp_excalidraw - GitHub](https://github.com/yctimlin/mcp_excalidraw)
- [Guide to the Figma MCP server - Figma Help](https://help.figma.com/hc/en-us/articles/32132100833559-Guide-to-the-Figma-MCP-server)

## Tasks

- M: Design SQLite schema and REST/HTML/Markdown routes for areas, screen boards (desktop + 390px), newest markers, and comments with link-readable board/area/newest URLs. (done when: Opening a board, area, or /design/newest URL returns current board specs, newest markers, and comments in clean readable HTML/Markdown/JSON without requiring client-side state.)
- L: Implement KesherAI's design-doc MCP server with add_design_board, replace_design_board, move_design_board, mark_design_board_newest, list_design_boards, get_design_board, and comment tools. (done when: An MCP client can list, add, replace, move, mark newest, and comment on boards, with changes persisted and immediately visible on the hub.)
- L: Build the interactive infinite canvas grouped by area with newest badges, comments, and responsive desktop + 390px mobile views. (done when: Canvas renders boards grouped by area with newest ribbons and comment threads on desktop and adapts cleanly to 390px mobile without horizontal overflow or broken hit targets.)
- S: Add repo/Markdown/JSON export so board updates can be snapshotted and verified cleanly. (done when: Exporting the design canvas produces valid Markdown/JSON snapshots matching the current hub state.)

## Language and weight

- **TypeScript + Node.js / Hono or Fastify + SQLite (WAL mode) for Hub Design-Doc Backend & MCP Server:** Lightweight (~35–50 MB RSS), serves public/link-addressable read views (`GET /design/board/:id`, `GET /design/area/:slug`, `GET /design/newest`, `GET /design/export.md`), exposes MCP tools over Streamable HTTP + stdio, and persists boards, areas, `newest` flags, and threaded comments atomically in SQLite.
- **TypeScript + React + HTML5 Canvas / SVG (`tldraw` SDK or custom virtualized pan-zoom canvas) for Desktop + 390px Mobile Board Viewer & Editor:** Renders screen boards grouped by area on a pan/zoom canvas with `newest` badges, inline comment threads, and responsive 390px mobile card/sheet fallback.
- **What to measure first:** Initial board-canvas render time with 100+ screen boards/frames on desktop and 390px mobile (target <100 ms / 60 FPS) and round-trip latency of an agent MCP `add_board` / `mark_newest` / `add_comment` call reflected in both the canvas and a fresh external link read (<200 ms).
