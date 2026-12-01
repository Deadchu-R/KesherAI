# KesherAI future (platform): let any…

Source: Gemini research agent's scheduled chat, read by KesherAI on 2026-12-01.

KesherAI#34 KesherAI future (platform): let any…

Research topic: KesherAI future (platform): let any page, tool or generated artifact in KesherAI be installed as its own separate app (like Claude artifacts installable as Mac/Windows apps; PWAs; Chrome 'install app'; Raycast/Tauri mini-apps) — own window, taskbar/tray icon, start menu entry, hotkey, optional start

Context: KesherAI is an open-source, local-first AI app for the computer and the phone (chat, images, video, audio, coding agents, a built-in browser). Its code and plans are public on GitHub.

Output rule: Answer as a report: what each competitor does (with links), what to take and what to leave, a concrete plan for KesherAI in numbered steps, which language or runtime suits each part, and a last line "Tasks:" with the buildable tasks (S, M or L). Use public sources only and name them.

Gemini said
Executive Summary: Turning Any KesherAI Page, Tool, or Artifact into a First-Class Mini-App

KesherAI already designs every page and inline chat widget around a unified component model. The next platform leap is letting a user click "Install as App" on any built-in page (such as PC Health, Task Inbox, or Travel), any tool, or any generated artifact so it becomes a standalone desktop/mobile mini-app with its own window, taskbar/dock/tray icon, Start Menu / app-launcher entry, global hotkey, and optional autostart on login—all powered by local models without requiring cloud login or manual code packaging.

On an RTX 3090 + Tauri v2 architecture, the cleanest design is One Host Daemon + Per-Mini-App Manifests & Sandboxed/Scoped Windows: instead of bloating the disk with dozens of full duplicate .exe/.app binaries per artifact, KesherAI registers a lightweight Mini-App Manifest (manifest.json), generates OS Start Menu / desktop / launch entries, spawns dedicated WebviewWindow instances with custom icons and titles, binds optional global shortcuts (tauri-plugin-global-shortcut), registers optional system-tray items (TrayIconBuilder) and login autostart (tauri-plugin-autostart), and routes AI/tool calls back to KesherAI's local inference & storage engine with explicit permission tiers.

1. What Competitors Do (and What to Take vs. Leave)

Claude "Install as App" for Artifacts (claude.com/resources/articles/install-as-app)

What it does: Turns interactive artifacts into standalone Mac and Windows apps with their own window and icon, menu bar/system tray items, system notifications, global shortcuts, always-on-top options, automatic updates when the underlying artifact changes, and three permission tiers (Default browser-like sandbox, App permissions like tray/hotkey/notifications, and Full computer access for files/commands).

What to take: One-click "Install as App" from any artifact or tool, automatic sync when the source artifact is updated, explicit re-approval after permission-expanding edits, and clear permission tiers (Default, App Capabilities, Full Local Access).

What to leave: Requiring an active internet connection and cloud account sign-in just to open an installed mini-app—KesherAI is local-first, so installed mini-apps must work offline against local models and local SQLite/files.

Progressive Web Apps (PWAs) & Browser "Install Page as App" (developer.mozilla.org, learn.microsoft.com, support.google.com)

What it does: Uses a web app manifest (display: standalone, icons, shortcuts, badges) so any page or web app gets its own window (without address bar or tab strip), taskbar/dock icon, Start Menu/app launcher entry, Alt+Tab presence, and optional auto-start on login.

What to take: Clean standalone window chrome, OS Start Menu / taskbar / home-screen integration, app shortcuts/context actions, and optional login autostart.

What to leave: Browser-profile fragmentation (where installing in one browser leaves another browser unaware and isolates storage) and inability to register custom system-wide hotkeys or native tray menus from standard web pages.

Raycast Extensions, Hotkeys & Launchers (raycast.com, manual.raycast.com/keyboard-shortcuts, manual.raycast.com/settings)

What it does: Turns small tools and workflows into fast, keyboard-first commands with customizable global hotkeys, quick enable/disable/uninstall management, menu-bar presence, and central shortcut overview/conflict awareness.

What to take: Global hotkeys for instant summon/toggle, a centralized Installed Mini-Apps & Hotkeys Manager (showing all assigned hotkeys, enable/disable toggles, and conflict warnings), and compact vs. expanded window modes.

What to leave: Cloud-account dependencies for core features or Mac-first parity gaps when targeting Windows + mobile users.

Tauri v2 Multi-Window, Tray, Global Shortcut & Autostart Primitives (v2.tauri.app/learn/window-customization, v2.tauri.app/learn/system-tray, v2.tauri.app/plugin/global-shortcut, v2.tauri.app/plugin/autostart)

What it does: Provides native WebviewWindow / WebviewWindowBuilder creation, custom window titles/icons/decorations/always-on-top flags, TrayIconBuilder system-tray icons and menus, tauri-plugin-global-shortcut for system-wide hotkeys, and tauri-plugin-autostart (LaunchAgent on macOS, startup entries on Windows/Linux) for launching on login.

What to take: Native OS integration directly in Rust without shipping a separate 150 MB browser runtime per mini-app.

What to leave: Leaving capability permissions wide open by default—explicitly scope Tauri capabilities and internal IPC channels per mini-app ID.

Sandboxed Offline Artifact Runtimes (npmjs.com/@storeforge/react-sandbox, oIDE ADR 0013)

What it does: Runs generated HTML/React artifacts inside a bundled offline runtime with controlled host messaging and dynamic resizing rather than relying on live external CDNs.

What to take: Bundling React/UI dependencies locally so generated artifacts render offline with zero external network calls, while isolating untrusted generated code from privileged host APIs.

What to leave: Giving every generated artifact unrestricted access to filesystem deletion or arbitrary shell execution.

2. Concrete Plan for KesherAI (Numbered Steps)

Define a MiniAppManifest Schema: Standardize every installable target (built-in page like /health or /travel, workflow tool, or chat-generated artifact) around a single manifest: id, name, kind ("page" | "tool" | "artifact"), source_ref (route ID, tool ID, or artifact version ID), icon_path, window (width, height, always_on_top, decorations), hotkey (optional accelerator string), tray (enabled, menu_items), autostart (enabled), permissions ("sandbox" | "desktop_ui" | "full_local"), and auto_update (boolean).

Build a Host-Backed Window & OS Integration Launcher: When a user clicks "Install as App" (from a chat artifact card, page header, or tool menu), save the manifest in SQLite, generate an OS Start Menu / Applications / .desktop entry (and mobile home-screen/shortcut entry where supported) that invokes kesher-app --launch-miniapp <id>, and register optional global-shortcut hotkeys, TrayIconBuilder tray entries, and autostart flags—all guarded by shortcut-conflict checks.

Isolate Execution by Permission Tier:

Tier 1 (sandbox): Runs generated artifacts in an offline-bundled sandboxed iframe/webview with only local state/prompt bridge access (no filesystem or shell APIs).

Tier 2 (desktop_ui): Allows custom window placement, always-on-top, system notifications, tray icon/menu, and local model/chat calls.

Tier 3 (full_local): Grants scoped access to KesherAI tools (file read/write, PC health actions, coding/browser tools), requiring explicit user approval and re-prompting whenever an artifact's code or requested permissions change.

Support Live Artifact Updates & Version Rollback: When a user refines an artifact in chat and saves a new version, push an update notification to any installed mini-app bound to that artifact_id, apply updates automatically when auto_update is enabled (re-checking if new permissions were added), and keep previous artifact versions in local SQLite for one-click rollback.

Add a Central "Installed Apps" Control Center: Provide a dedicated view (and inline chat card) in KesherAI to list all installed mini-apps, edit hotkeys/autostart/always-on-top/permissions, inspect local model token usage per mini-app, and cleanly uninstall (removing OS shortcuts, hotkeys, tray items, and autostart entries).

3. Which Language or Runtime Suits Each Part

OS Window Spawning, Tray Icons, Global Hotkeys & Autostart (kesher-miniapps): Rust + Tauri v2 (WebviewWindowBuilder, TrayIconBuilder, tauri-plugin-global-shortcut, tauri-plugin-autostart) — low memory footprint, direct OS API access across Windows/macOS/Linux, and strong type/capability enforcement.

OS Shortcut / Start Menu Registration & Conflict Detection: Rust (winreg / .lnk / .desktop / LaunchAgent adapters) — clean native filesystem/registry handling without shell-script fragility.

Mini-App UI, Inline "Install as App" Action & Settings Manager: TypeScript + React + Tailwind CSS (with Hebrew RTL/English LTR logical layout support) — reuses KesherAI's existing page and inline widget components directly.

Offline Artifact Bundling & Sandbox Bridge: JavaScript/TypeScript (bundled offline esbuild/Vite runtime + sandboxed iframe postMessage / Tauri scoped IPC) — renders generated React/HTML artifacts offline with strict origin and capability boundaries.

Sources

Claude by Anthropic — Turn artifacts into Mac and Windows apps (Nov 24, 2026)

Reddit r/ClaudeAI — Claude can now install artifacts as Mac and Windows desktop apps (Nov 25, 2026)

MindStudio — Claude Artifacts Can Now Become Downloadable Desktop Apps (Nov 28, 2026)

MDN Web Docs — Installing and uninstalling web apps (Sep 17, 2026)

Microsoft Learn — Use Progressive Web Apps (PWAs) in Microsoft Edge (Mar 10, 2026)

Google Chrome Help — Use web apps on Computer

Raycast — Your shortcut to everything

Raycast Manual — Keyboard Shortcuts

Raycast Manual — Settings

Tauri v2 Docs — Window Customization

Tauri v2 Docs — System Tray (Nov 29, 2026)

Tauri v2 Docs — Global Shortcut Plugin

Tauri v2 Docs — Autostart Plugin

npm — @storeforge/react-sandbox

GitHub (frostlogic-ab/oIDE) — ADR 0013: React designs run in a bundled offline runtime (Nov 26, 2026)

Tasks: [S] Define MiniAppManifest schema and SQLite storage table supporting pages, tools, and versioned artifacts with permission tiers and autostart/hotkey fields; [M] Implement Rust/Tauri mini-app launcher supporting dedicated WebviewWindow creation, tray icons, global hotkeys with conflict checks, login autostart, and OS Start Menu/shortcut registration; [L] Build offline-bundled sandboxed artifact runtime, live artifact version update/rollback flow, permission re-approval prompts, and the Installed Mini-Apps management UI/chat card.

Claude Artifacts Just Became Desktop Apps (3 Catches)
This video demonstrates how Claude's "Install as app" feature works in practice on desktop and highlights key permission and behavior trade-offs relevant to designing KesherAI's installable mini-apps.
