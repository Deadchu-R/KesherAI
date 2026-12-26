/**
 * Chat surfaces: how one installed component shows an item inside the chat (Roee 28.11: every installed tool opens,
 * edits and creates inside the chat; RESEARCH_LOG "2026-11-28 — every tool inside the chat"). The chat knows only this
 * registry and never imports a component itself: a surface's card and panel are loaded with `import()` the first time
 * they are shown, so a surface whose part is off adds about zero bytes to the chat.
 *
 * Display (Roee's decision): a card in the message, the side panel beside the chat, and full screen; under 1100 px
 * (the phone, also in remote) the panel opens full screen by itself (styles.css `.artifact-panel`).
 *
 * ## How to add a surface
 * 1. Write the panel: a React module whose component takes {@link SurfacePanelProps} (`item`, `full`, `onFull`) and
 *    closes with `closePanel()` from ArtifactPanel. Keep heavy libraries inside that module (or behind its own
 *    `import()`), never in this file.
 * 2. Add one entry to {@link BUILT_IN}: `id`, `title`, `kinds`, `fileTypes` (the files its "Open in chat" chip opens),
 *    `panel: () => import("./MyPanel").then((m) => ({ default: m.MyPanel }))`, the agent `tools` that make or change
 *    it, `phone` ("edit", "view+ask" or "open-on-pc"), `versions`, and when it applies `card` (a small lazy preview
 *    in the message). This index is loaded by every chat page, so keep it to names and loaders: its `fromResult`
 *    (which tool step made which item) and `selection` (the "ask about / change only this" message) go in
 *    surface-readers.ts under the same id, loaded on first use; a file type or tool list it needs goes in
 *    surface-files.ts (the budget test in surfaces-budget.test.ts keeps the index small).
 * 3. If it belongs to a part (Settings → Parts) set `part`, and `plugin` when its page comes from a plugin: while that
 *    part is off (or its plugin is not loaded) the surface is not registered, and its files show the install offer.
 * 4. Test it in surfaces.test.ts (registered from parts, `fromResult`, the file types), in Hebrew and English, on a
 *    390 px phone and over remote.
 *
 * No React or network here (only types and `import()`), so the registry is tested on its own; chat/surface-ui.tsx wires it to the
 * parts and plugins the server reports (`/api/parts`, `/api/plugins/ui`).
 */
import type { ComponentType } from "react";
import { GRAPH_FILES } from "@kesher/shared";
import { ITEM_KINDS, type ItemKind } from "./doc-items";
import { EDITOR_FILES, EDITOR_NAMES, type EditorId } from "./editor-handoff";
import { BEST_DATA_KIND, BLUEPRINT_TOOLS, CODE_FILES, COMPARE_DATA_KIND, IMAGE_FILES, MODEL_FILES, SCENE_TOOLS, SOUND_FILES, VIDEO_FILES } from "./surface-files";
import { pluginSurface, type PluginSurfaceDecl } from "./plugin-surfaces";

/** What a surface lets the phone do: edit there, view and ask the model, or only "Open on the PC". */
export type SurfacePhone = "edit" | "view+ask" | "open-on-pc";

/** What a tool step carries besides its text: the ids of the pictures, videos and sounds it made. */
export interface ResultExtra {
  assetIds?: readonly string[];
  videoIds?: readonly string[];
  audioIds?: readonly string[];
  /** Data a tool made for one of KesherAI's own surfaces (`kind` names it, e.g. `flight-prices`: the price calendar). */
  surface?: { kind: string; data: unknown };
}

/** One item open in a surface: which surface, its kind and id, the chat, a title, and a chat file when it is one. */
export interface SurfaceItem {
  surface: string;
  kind: string;
  /** The item's id (a document's id, or the chat file's path). */
  id: string;
  convId?: string;
  title?: string;
  /** A file in the chat's folder (path inside it, with `/`). */
  path?: string;
  /** The version a tool step made, for the card's "v3". */
  ver?: number;
  /** A surface's own payload from the step (the graph surface keeps the tool's result here for its card). */
  data?: string;
  /** The unified diff a file-writing step made (the code surface's card counts it, its panel opens on it). */
  diff?: string;
}

/** What the panel shell gives a surface's panel. */
export interface SurfacePanelProps {
  item: SurfaceItem;
  full: boolean;
  onFull: () => void;
}

/** What the chat gives a surface's card in the message. */
export interface SurfaceCardProps {
  item: SurfaceItem;
  /** The version the step made. */
  ver?: number;
  /** The model is still working (a card that first shows then may open the panel on a wide screen). */
  live?: boolean;
  /** Switches this chat to a cloud model (the remote card's "continue on a cloud model"); with the model's name for the button. */
  onCloud?: () => void;
  cloudName?: string;
}

/** A selection in a surface's panel, for its "ask about this / change only this" message. */
export interface SurfaceSelection {
  item: SurfaceItem;
  title: string;
  selection: string;
  instruction: string;
  change: boolean;
  he: boolean;
}

/** A module loaded on first use (React.lazy's shape). */
export type SurfaceLoader<P> = () => Promise<{ default: ComponentType<P> }>;

/** How one component shows its items in the chat. */
export interface ChatSurface {
  id: string;
  /** Its name for chips and menus. */
  title: { he: string; en: string };
  /** Item kinds it opens ("doc", "image", "model"...). */
  kinds: readonly string[];
  /** The chat files it opens (their "Open in chat" chip). */
  fileTypes?: RegExp;
  /** The part that must be on (Settings → Parts); none: always there. */
  part?: string;
  /** The plugin whose page it shows; registered only once that plugin's pages are loaded. */
  plugin?: string;
  /** Which item a tool step made or opened, from its result (a built-in surface's is in surface-readers.ts). */
  fromResult?(tool: string, ok: boolean, output: string, extra?: ResultExtra): Omit<SurfaceItem, "surface"> | undefined;
  /** A small preview in the message (no heavy dependencies); none: the chat's plain card. */
  card?: SurfaceLoader<SurfaceCardProps>;
  /** The panel (loaded when it first opens). */
  panel: SurfaceLoader<SurfacePanelProps>;
  /** Extra class names on the panel shell (a surface's own styles). */
  panelClass?: string;
  /** Agent tools that make or change its items (names only; the part registers them). */
  tools: readonly string[];
  phone: SurfacePhone;
  /** The chat message for a part the user selected in the panel (a built-in surface's is in surface-readers.ts; see {@link surfaceSelection}). */
  selection?(p: SurfaceSelection): string;
  /** "server": every hand edit and ask-edit saves a new version on the server; "none": the file itself. */
  versions: "server" | "none";
}

/** What a surface reads from tool steps and sends for a selection; the built-in ones live in surface-readers.ts. */
export type SurfaceReader = Pick<ChatSurface, "fromResult" | "selection">;

/**
 * A surface the phone views and asks about (`phone: "view+ask"`) whose item is the file or result itself (`versions: "none"`).
 *
 * @param s - The rest of the surface.
 * @returns The surface.
 */
function viewSurface(s: Omit<ChatSurface, "phone" | "versions">): ChatSurface {
  return { ...s, phone: "view+ask", versions: "none" };
}

/** The names of a surface whose data kind is its id and that one tool makes (shorter for every chat page). */
function named(id: string, he: string, en: string, tool: string): Pick<ChatSurface, "id" | "title" | "kinds" | "tools"> {
  return { id, title: { he, en }, kinds: [id], tools: [tool] };
}

/** A document, sheet or deck: the same panel and card as before the registry (DocPanel.tsx). */
function docSurface(kind: ItemKind, title: { he: string; en: string }): ChatSurface {
  return {
    id: kind,
    title,
    kinds: [kind],
    card: () => import("./DocPanel").then((m) => ({ default: m.ItemSurfaceCard })),
    panel: () => import("./DocPanel").then((m) => ({ default: m.ItemSurface })),
    panelClass: "doc-panel",
    tools: [ITEM_KINDS[kind].tool],
    phone: "edit",
    versions: "server",
  };
}

/** The item kind and agent tools of each editor. */
const EDITOR_SURFACE: Record<EditorId, { kind: string; tools: readonly string[]; phone: SurfacePhone }> = {
  "image-editor": { kind: "image", tools: ["make_ui_sprite", "texture_denoise", "style_image", "heal_image", "effect_image", "liquify_image", "export_image", "refine_edge"], phone: "edit" },
  "video-editor": { kind: "video", tools: ["generate_video"], phone: "view+ask" },
  "sound-editor": { kind: "audio", tools: ["make_music", "make_sound", "speak_text"], phone: "view+ask" },
  "model-editor": { kind: "model", tools: [], phone: "edit" },
};

/** An editor plugin's page shown in the panel on a chat file (until it declares its own `ui.surfaces`). */
function editorSurface(id: EditorId): ChatSurface {
  const e = EDITOR_SURFACE[id];
  return {
    id,
    title: EDITOR_NAMES[id],
    kinds: [e.kind],
    fileTypes: EDITOR_FILES[id],
    part: id,
    plugin: id,
    panel: () => import("./chat/PluginSurface").then((m) => ({ default: m.PluginSurface })),
    panelClass: "plugin-surface",
    tools: e.tools,
    phone: e.phone,
    versions: "none",
  };
}

/**
 * Every surface KesherAI knows, installed or not (the registry keeps the installed ones). Only what the chat needs
 * before an item shows: what each tool step made is read by surface-readers.ts, loaded on first use.
 */
export const BUILT_IN: readonly ChatSurface[] = [
  docSurface("doc", { he: "מסמך", en: "Document" }),
  docSurface("sheet", { he: "גיליון", en: "Sheet" }),
  docSurface("deck", { he: "מצגת", en: "Slides" }),
  // Code files: `write_file` / `edit_file` results and "Open in chat" on a source file (CodePanel.tsx).
  {
    id: "code",
    title: { he: "קוד", en: "Code" },
    kinds: ["code"],
    fileTypes: CODE_FILES,
    card: () => import("./CodePanel").then((m) => ({ default: m.CodeCard })),
    panel: () => import("./CodePanel").then((m) => ({ default: m.CodePanel })),
    panelClass: "code-panel",
    tools: ["write_file", "edit_file"],
    phone: "edit",
    versions: "none",
  },
  // Pictures: `generate_image` / `edit_image` and any chat picture file (ImagePanel.tsx: zoom, compare, crop, resize,
  // change an area, "Ask about this area"). Before the editor surfaces so a picture file opens here first.
  {
    id: "image",
    title: { he: "תמונה", en: "Picture" },
    kinds: ["image"],
    fileTypes: IMAGE_FILES,
    card: () => import("./ImagePanel").then((m) => ({ default: m.ImageCard })),
    panel: () => import("./ImagePanel").then((m) => ({ default: m.ImagePanel })),
    panelClass: "image-panel",
    tools: ["generate_image", "edit_image"],
    phone: "edit",
    versions: "server",
  },
  // Visual scripts: `unreal_change_graph` / `unity_change_graph` and the graph files (BlueprintPanel.tsx; the accepted
  // changes go back through the same write tool with its approval).
  viewSurface({
    id: "blueprint",
    title: { he: "סקריפט חזותי", en: "Visual script" },
    kinds: ["blueprint"],
    fileTypes: GRAPH_FILES,
    card: () => import("./BlueprintPanel").then((m) => ({ default: m.BlueprintCard })),
    panel: () => import("./BlueprintPanel").then((m) => ({ default: m.BlueprintPanel })),
    panelClass: "blueprint-panel",
    tools: BLUEPRINT_TOOLS,
  }),
  // 3D models: .glb/.gltf/.fbx/.obj files and `make_3d` results (ModelPanel.tsx); the 3D editor opens from it.
  viewSurface({
    id: "model",
    title: { he: "מודל תלת ממד", en: "3D model" },
    kinds: ["model"],
    fileTypes: MODEL_FILES,
    card: () => import("./ModelPanel").then((m) => ({ default: m.ModelCard })),
    panel: () => import("./ModelPanel").then((m) => ({ default: m.ModelPanel })),
    panelClass: "model-panel",
    tools: ["make_3d"],
  }),
  // Unity, Unreal and Godot scenes: the hierarchy and diff panel, one item per engine (ScenesPanel.tsx).
  viewSurface({
    id: "scenes",
    title: { he: "סצנות", en: "Scenes" },
    kinds: ["scene"],
    card: () => import("./ScenesPanel").then((m) => ({ default: m.ScenesCard })),
    panel: () => import("./ScenesPanel").then((m) => ({ default: m.ScenesPanel })),
    panelClass: "scenes-panel",
    tools: Object.keys(SCENE_TOOLS),
  }),
  // Video and sound open in their own surface (player, waveform, ask); the editor plugins are its "Full editor". Each
  // trim is a new file in the chat's shared/ folder (MediaSurface.tsx).
  viewSurface({
    id: "video",
    title: { he: "וידאו", en: "Video" },
    kinds: ["video"],
    fileTypes: VIDEO_FILES,
    card: () => import("./MediaSurface").then((m) => ({ default: m.VideoCard })),
    panel: () => import("./MediaSurface").then((m) => ({ default: m.VideoPanel })),
    panelClass: "media-panel",
    tools: ["generate_video", "animate_picture", "media_range"],
  }),
  viewSurface({
    id: "sound",
    title: { he: "סאונד", en: "Sound" },
    kinds: ["audio"],
    fileTypes: SOUND_FILES,
    card: () => import("./MediaSurface").then((m) => ({ default: m.SoundCard })),
    panel: () => import("./MediaSurface").then((m) => ({ default: m.SoundPanel })),
    panelClass: "media-panel",
    tools: ["make_music", "make_sound", "speak_text", "media_range"],
  }),
  // Computer control: a small card and the live view; the phone watches and asks (ControlSurface.tsx).
  viewSurface({
    id: "control",
    title: { he: "שליטה במחשב", en: "Computer control" },
    kinds: ["control"],
    card: () => import("./ControlSurface").then((m) => ({ default: m.ControlCard })),
    panel: () => import("./ControlSurface").then((m) => ({ default: m.ControlPanel })),
    panelClass: "control-panel",
    tools: ["computer_screenshot", "computer_click", "computer_type", "computer_key", "computer_open_app", "computer_tree", "computer_invoke", "computer_set_value", "computer_windows"],
  }),
  // Remote control of the PC (remote_control_status, remote_capture_*): the card shows the state, the panel is the Remote page (monitor picker, live picture, taps, trackpad, and the "Faster capture" switch with its measurement) (RemoteSurface.tsx).
  viewSurface({
    id: "remote-control",
    title: { he: "שליטה מהטלפון", en: "Remote control" },
    kinds: ["remote-control"],
    card: () => import("./RemoteSurface").then((m) => ({ default: m.RemoteCard })),
    panel: () => import("./RemoteSurface").then((m) => ({ default: m.RemotePanel })),
    panelClass: "remote-panel",
    tools: ["remote_control_status", "remote_capture_status", "remote_capture_set", "remote_capture_measure"],
  }),
  // Word files: a `.docx` chat file and `docx_open` results open the document editor with "Save to Word" (WordPanel.tsx;
  // the server brings the file in and writes it back, one .bak; the phone sends file ids only).
  {
    id: "word",
    title: { he: "קובץ Word", en: "Word file" },
    kinds: ["word"],
    fileTypes: /\.docx$/i,
    card: () => import("./WordPanel").then((m) => ({ default: m.WordCard })),
    panel: () => import("./WordPanel").then((m) => ({ default: m.WordPanel })),
    panelClass: "doc-panel word-panel",
    tools: ["docx_open", "docx_save"],
    phone: "edit",
    versions: "server",
  },
  // Study pages, the whiteboard and plugin pages and panels (PagePanel.tsx); built for touch, so the phone edits.
  {
    id: "page",
    title: { he: "עמוד", en: "Page" },
    kinds: ["study", "canvas", "plugin-page", "plugin-panel", "app"],
    card: () => import("./PagePanel").then((m) => ({ default: m.PageCard })),
    panel: () => import("./PagePanel").then((m) => ({ default: m.PagePanel })),
    panelClass: "page-panel",
    tools: [],
    phone: "edit",
    versions: "none",
  },
  // Flight prices (flight_prices): the month heat-map calendar and the ranked options (FlightsSurface.tsx).
  viewSurface({
    id: "flights",
    title: { he: "טיסות", en: "Flights" },
    kinds: ["flights"],
    card: () => import("./FlightsSurface").then((m) => ({ default: m.FlightsCard })),
    panel: () => import("./FlightsSurface").then((m) => ({ default: m.FlightsPanel })),
    panelClass: "flights-panel",
    tools: ["flight_prices", "travel_search_flights"],
  }),
  // Stays and tours (stay_search, tour_search): separate from flights, each its own lazy panel; and the saved-options comparison.
  viewSurface({
    ...named("stays", "לינה", "Stays", "stay_search"),
    card: () => import("./StaysSurface").then((m) => ({ default: m.StaysCard })),
    panel: () => import("./StaysSurface").then((m) => ({ default: m.StaysPanel })),
    panelClass: "flights-panel",
  }),
  viewSurface({
    id: "travel-compare",
    title: { he: "השוואת אפשרויות", en: "Compare options" },
    kinds: [COMPARE_DATA_KIND],
    card: () => import("./TravelCompare").then((m) => ({ default: m.TravelCompareCard })),
    panel: () => import("./TravelCompare").then((m) => ({ default: m.TravelComparePanel })),
    panelClass: "flights-panel",
    tools: ["travel_compare"],
  }),
  viewSurface({
    id: "travel-best",
    title: { he: "האפשרות הכי טובה", en: "Best option" },
    kinds: [BEST_DATA_KIND],
    card: () => import("./TravelBest").then((m) => ({ default: m.TravelBestCard })),
    panel: () => import("./TravelBest").then((m) => ({ default: m.TravelBestPanel })),
    panelClass: "flights-panel",
    tools: ["travel_best_option"],
  }),
  viewSurface({
    ...named("tours", "סיורים ומקומות", "Tours and places", "tour_search"),
    card: () => import("./ToursSurface").then((m) => ({ default: m.ToursCard })),
    panel: () => import("./ToursSurface").then((m) => ({ default: m.ToursPanel })),
    panelClass: "flights-panel",
  }),
  // The Gemini research reader: the same page as in Settings, as the side panel (ResearchReaderSurface.tsx).
  viewSurface({
    ...named("research-reader", "קורא מחקרי Gemini", "Gemini research reader", "research_reader_status"),
    card: () => import("./ResearchReaderSurface").then((m) => ({ default: m.ReaderCard })),
    panel: () => import("./ResearchReaderSurface").then((m) => ({ default: m.ReaderPanel })),
  }),
  // A specialised engine agent's job (engine_agent): the step card with its verification (EngineAgentCard.tsx).
  viewSurface({
    ...named("engine-agent", "סוכן מנוע", "Engine agent", "engine_agent"),
    card: () => import("./EngineAgentCard").then((m) => ({ default: m.EngineAgentStepCard })),
    panel: () => import("./EngineAgentCard").then((m) => ({ default: m.EngineAgentPanel })),
    panelClass: "ea-panel",
  }),
  // A team answer (fanout_synthesize): the planner, workers and synthesizer hops stored with the step (FanoutTrace.tsx).
  viewSurface({
    ...named("fanout-trace", "תשובת צוות", "Team answer", "fanout_synthesize"),
    card: () => import("./FanoutTrace").then((m) => ({ default: m.FanoutTraceCard })),
    panel: () => import("./FanoutTrace").then((m) => ({ default: m.FanoutTracePanel })),
  }),
  // A game project's workspace (game_workspace): scene, view, console, materials, animation, graphs, code (engine/EngineWorkspaceCard.tsx).
  viewSurface({
    ...named("engine-workspace", "סביבת עבודה למשחק", "Game workspace", "game_workspace"),
    card: () => import("./engine/EngineWorkspaceCard").then((m) => ({ default: m.WorkspaceCard })),
    panel: () => import("./engine/EngineWorkspaceCard").then((m) => ({ default: m.WorkspacePanel })),
  }),
  {
    ...named("game-dev-team", "מצב צוות פיתוח משחקים", "Game-Dev Team Mode", "game_dev_team_settings"),
    card: () => import("./GameDevTeam").then((m) => ({ default: m.GameDevTeamCard })),
    panel: () => import("./GameDevTeam").then((m) => ({ default: m.GameDevTeamPanel })),
    phone: "edit",
    versions: "none",
  },
  // Provider usage (r-20261202-43): each provider's quota left, when it fills again, its failures (ProviderUsage.tsx).
  viewSurface({
    ...named("provider-usage", "שימוש בספקים", "Provider usage", "provider_usage"),
    card: () => import("./ProviderUsage").then((m) => ({ default: m.UsageCard })),
    panel: () => import("./ProviderUsage").then((m) => ({ default: m.UsagePanel })),
  }),
  // Tasks > Gemini code (gemini_code_status): the Gemini chat agents' small code tasks; the card shows the counts, the panel is the live page (pages/GeminiCodeTab.tsx).
  viewSurface({
    ...named("gemini-code", "Gemini קוד", "Gemini code", "gemini_code_status"),
    card: () => import("./pages/GeminiCodeTab").then((m) => ({ default: m.GeminiCodeCard })),
    panel: () => import("./pages/GeminiCodeTab").then((m) => ({ default: m.GeminiCodePanel })),
  }),
  // The lead chat's status (lead_status): the "what is waiting" counts and the approvals in the card, the live panel (LeadSurface.tsx).
  viewSurface({
    ...named("lead-status", "שיחת ניהול", "Lead chat", "lead_status"),
    card: () => import("./pages/LeadSurface").then((m) => ({ default: m.LeadStatusCard })),
    panel: () => import("./pages/LeadSurface").then((m) => ({ default: m.LeadStatusPanel })),
  }),
  // Designs tab's publish folder (design_publish_status): a read-only status card; the batch button acts directly (pages/DesignPublishFolder.tsx).
  viewSurface({
    id: "design-publish",
    title: { he: "פרסום עיצובים", en: "Design publishing" },
    kinds: ["design-publish"],
    card: () => import("./pages/DesignPublishFolder").then((m) => ({ default: m.PublishStatusCard })),
    panel: () => import("./pages/DesignPublishFolder").then((m) => ({ default: m.PublishStatusPanel })),
    tools: ["design_publish_status", "design_drive_retry"],
  }),
  // The Designs approvals canvas (design_canvas_status): the canvas in the card (short) and the panel; its Approve / Reject / Publish buttons act directly (pages/DesignCanvas.tsx).
  viewSurface({
    ...named("design-canvas", "קנבס עיצובים", "Design canvas", "design_canvas_status"),
    card: () => import("./pages/DesignCanvas").then((m) => ({ default: m.DesignCanvasCard })),
    panel: () => import("./pages/DesignCanvas").then((m) => ({ default: m.DesignCanvasPanel })),
  }),
  // "Copy many for Gemini" (gemini_batch_status): the Tasks bulk copy as a chat card; the buttons act directly (pages/GeminiBatch.tsx).
  viewSurface({
    ...named("gemini-batch", "העתקה מרוכזת ל-Gemini", "Copy many for Gemini", "gemini_batch_status"),
    card: () => import("./pages/GeminiBatch").then((m) => ({ default: m.GeminiBatchCard })),
    panel: () => import("./pages/GeminiBatch").then((m) => ({ default: m.GeminiBatchSurfacePanel })),
  }),
  // Kesher Companion (companion_status): the PC program that keeps KesherAI running; the card shows its state, the panel has the page's buttons (pages/CompanionPage.tsx).
  viewSurface({
    ...named("companion", "Kesher Companion", "Kesher Companion", "companion_status"),
    card: () => import("./pages/CompanionPage").then((m) => ({ default: m.CompanionCard })),
    panel: () => import("./pages/CompanionPage").then((m) => ({ default: m.CompanionPanel })),
  }),
  // Plugin sandbox (plugin_sandbox_status): the OS sandbox of plugin programs; the card counts the sandboxed ones, the panel has the setting, each plugin's badge and network switch (PluginSandbox.tsx).
  viewSurface({
    ...named("plugin-sandbox", "ארגז חול לתוספים", "Plugin sandbox", "plugin_sandbox_status"),
    card: () => import("./PluginSandbox").then((m) => ({ default: m.SandboxCard })),
    panel: () => import("./PluginSandbox").then((m) => ({ default: m.SandboxPanel })),
  }),
  // Connector check (connector_compat): does each online connector, extension and plugin from Claude work here, partly or not, and why; the card has the summary, the panel each item (ConnectorCompat.tsx).
  viewSurface({
    ...named("connector-compat", "בדיקת מחברים ותוספים", "Connector check", "connector_compat"),
    card: () => import("./ConnectorCompat").then((m) => ({ default: m.CompatCard })),
    panel: () => import("./ConnectorCompat").then((m) => ({ default: m.CompatPanel })),
  }),
  // Plugin updates (plugin_update_status): the timer that updates marketplace plugins; the card says what waits, the panel has the switch, the interval and Check now (PluginUpdates.tsx).
  viewSurface({
    ...named("plugin-updates", "עדכוני תוספים", "Plugin updates", "plugin_update_status"),
    card: () => import("./PluginUpdates").then((m) => ({ default: m.UpdatesCard })),
    panel: () => import("./PluginUpdates").then((m) => ({ default: m.UpdatesPanel })),
  }),
  // What reaches the phone (notify_categories_status): a switch per notification category, in the card itself; the
  // phone changes it too, so "edit" (PhoneCategories.tsx).
  {
    ...named("notify-categories", "מה מגיע לטלפון", "What reaches the phone", "notify_categories_status"),
    card: () => import("./PhoneCategories").then((m) => ({ default: m.PhoneCategoriesCard })),
    panel: () => import("./PhoneCategories").then((m) => ({ default: m.PhoneCategoriesPanel })),
    phone: "edit",
    versions: "none",
  },
  // Settings > Watch's "Send test notification" (watch_notification_test) and the asks answered from the watch, the
  // phone or ntfy (device_answers_status): the button, the three steps and the answers list, in the card
  // itself; acts through its own API call, and the phone runs it too, so "edit" (WatchNotifyTest.tsx).
  {
    id: "watch-notify-test",
    title: { he: "בדיקת התראה לשעון", en: "Watch notification test" },
    kinds: ["watch-notify-test"],
    card: () => import("./WatchNotifyTest").then((m) => ({ default: m.WatchNotifyTestCard })),
    panel: () => import("./WatchNotifyTest").then((m) => ({ default: m.WatchNotifyTestPanel })),
    tools: ["watch_notification_test", "device_answers_status"],
    phone: "edit",
    versions: "none",
  },
  // Settings > Connector (connector_tools_status): the areas of KesherAI's tools other AI apps may use, a switch each, the
  // calls waiting for the owner's yes and the log; acts through its own API calls, also on the phone (ConnectorTools.tsx).
  {
    ...named("connector-tools", "מחבר: כלים לאפליקציות אחרות", "Connector: tools for other apps", "connector_tools_status"),
    card: () => import("./ConnectorTools").then((m) => ({ default: m.ConnectorToolsCard })),
    panel: () => import("./ConnectorTools").then((m) => ({ default: m.ConnectorToolsPanel })),
    phone: "edit",
    versions: "none",
  },
  // The Home inside the chat (my_screen): what waits, shorter in the card, with today in the panel (MyScreenSurface.tsx).
  viewSurface({
    ...named("my-screen", "המסך שלי", "My screen", "my_screen"),
    card: () => import("./MyScreenSurface").then((m) => ({ default: m.MyScreenCard })),
    panel: () => import("./MyScreenSurface").then((m) => ({ default: m.MyScreenPanel })),
  }),
  // The Updates page (app_update_status): installed version, the wait for a free moment, the last rollback (AppUpdatesSurface.tsx).
  viewSurface({
    ...named("app-updates", "עדכונים", "Updates", "app_update_status"),
    card: () => import("./AppUpdatesSurface").then((m) => ({ default: m.AppUpdatesCard })),
    panel: () => import("./AppUpdatesSurface").then((m) => ({ default: m.AppUpdatesPanel })),
  }),
  // Tasks › Code's autonomy (autonomy_status): the four PR counts, the auto-merge rule, the self-release (pages/AutonomySurface.tsx).
  viewSurface({
    ...named("autonomy", "אוטונומיה של קוד", "Code autonomy", "autonomy_status"),
    card: () => import("./pages/AutonomySurface").then((m) => ({ default: m.AutonomyCard })),
    panel: () => import("./pages/AutonomySurface").then((m) => ({ default: m.AutonomyPanel })),
  }),
  // Settings › Task inbox's "move tasks that wait too long" (stale_move_status): hours, backup agent, history line (settings/StaleMoveSurface.tsx).
  viewSurface({
    ...named("stale-move", "משימות שמחכות יותר מדי", "Tasks waiting too long", "stale_move_status"),
    card: () => import("./settings/StaleMoveSurface").then((m) => ({ default: m.StaleMoveCard })),
    panel: () => import("./settings/StaleMoveSurface").then((m) => ({ default: m.StaleMovePanel })),
  }),
  // Sensitive or clean tasks (task_sensitivity_status): the all / sensitive / clean filter in category order, "Check again" (pages/TaskSensitivitySurface.tsx).
  viewSurface({
    ...named("task-sensitivity", "משימות רגישות", "Sensitive tasks", "task_sensitivity_status"),
    card: () => import("./pages/TaskSensitivitySurface").then((m) => ({ default: m.TaskSensitivityCard })),
    panel: () => import("./pages/TaskSensitivitySurface").then((m) => ({ default: m.TaskSensitivityPanel })),
  }),
  // "Stop what is stuck" (stuck_stop_status; settings/StuckStopSurface.tsx).
  viewSurface({
    ...named("stuck-stop", "עצירה של מה שתקוע", "Stop what is stuck", "stuck_stop_status"),
    card: () => import("./settings/StuckStopSurface").then((m) => ({ default: m.StuckStopCard })),
    panel: () => import("./settings/StuckStopSurface").then((m) => ({ default: m.StuckStopPanel })),
  }),
  // The Task Inbox's approval cards and the three permission tiers (step_permissions_status; settings/StepPermissionsSurface.tsx).
  viewSurface({
    ...named("step-permissions", "אישורי סוכנים והרשאות", "Agent approvals and permissions", "step_permissions_status"),
    card: () => import("./settings/StepPermissionsSurface").then((m) => ({ default: m.StepPermissionsCard })),
    panel: () => import("./settings/StepPermissionsSurface").then((m) => ({ default: m.StepPermissionsPanel })),
  }),
  // Settings › Browser and computer › Autonomy budget (autonomy_budget_status; settings/AutonomyBudgetSurface.tsx).
  viewSurface({
    ...named("autonomy-budget", "תקציב צעדים לאוטונומיה", "Autonomy budget", "autonomy_budget_status"),
    card: () => import("./settings/AutonomyBudgetSurface").then((m) => ({ default: m.AutonomyBudgetCard })),
    panel: () => import("./settings/AutonomyBudgetSurface").then((m) => ({ default: m.AutonomyBudgetPanel })),
  }),
  // Settings › Model team › light jobs (light_jobs_status): titles, tags and query rewrite for the small model (settings/LightJobsSurface.tsx).
  viewSurface({
    ...named("light-jobs", "עבודות קלות למודל קטן", "Small-model light jobs", "light_jobs_status"),
    card: () => import("./settings/LightJobsSurface").then((m) => ({ default: m.LightJobsCard })),
    panel: () => import("./settings/LightJobsSurface").then((m) => ({ default: m.LightJobsPanel })),
  }),
  // A Figma file's comments (figma_comments): open threads in the card, replies in the panel (FigmaCommentsSurface.tsx).
  {
    ...named("figma-comments", "תגובות Figma", "Figma comments", "figma_comments"),
    card: () => import("./FigmaCommentsSurface").then((m) => ({ default: m.FigmaCommentsCard })),
    panel: () => import("./FigmaCommentsSurface").then((m) => ({ default: m.FigmaCommentsPanel })),
    phone: "edit",
    versions: "none",
  },
  // Models > Chat's big MoE models (moe_models_status): a Download button with the size per row (MoeCatalog.tsx).
  viewSurface({
    ...named("moe-models", "מודלי MoE גדולים", "Big MoE models", "moe_models_status"),
    card: () => import("./MoeCatalog").then((m) => ({ default: m.MoeChatCard })),
    panel: () => import("./MoeCatalog").then((m) => ({ default: m.MoeChatPanel })),
  }),
  // Who waits on whom (who_waits): what waits for you and each agent's line (WhoWaits.tsx).
  viewSurface({
    ...named("who-waits", "מי מחכה למי", "Who waits on whom", "who_waits"),
    card: () => import("./WhoWaits").then((m) => ({ default: m.WhoWaitsCard })),
    panel: () => import("./WhoWaits").then((m) => ({ default: m.WhoWaitsPanel })),
  }),
  // Settings › Browser and computer › Sites (sites_status): allowed and blocked sites, add and remove (settings/SitesSurface.tsx).
  viewSurface({
    ...named("sites", "אתרים מותרים וחסומים", "Allowed and blocked sites", "sites_status"),
    card: () => import("./settings/SitesSurface").then((m) => ({ default: m.SitesCard })),
    panel: () => import("./settings/SitesSurface").then((m) => ({ default: m.SitesPanel })),
  }),
  // Settings › Task inbox's "when a provider hits its limit" (limit_fallback_status): the switch, the order, who waits for a reset (settings/LimitFallbackSurface.tsx).
  viewSurface({
    ...named("limit-fallback", "מעבר אוטומטי כשמגיעים למגבלה", "Switch when a limit is hit", "limit_fallback_status"),
    card: () => import("./settings/LimitFallbackSurface").then((m) => ({ default: m.LimitFallbackCard })),
    panel: () => import("./settings/LimitFallbackSurface").then((m) => ({ default: m.LimitFallbackPanel })),
  }),
  // The Tasks page's dispatcher (dispatcher_status): on/off, the waiting tasks in its order with the reason, "why?" and its chat (pages/DispatcherSurface.tsx).
  viewSurface({
    ...named("dispatcher", "מתזמן המשימות", "Task dispatcher", "dispatcher_status"),
    card: () => import("./pages/DispatcherSurface").then((m) => ({ default: m.DispatcherCard })),
    panel: () => import("./pages/DispatcherSurface").then((m) => ({ default: m.DispatcherPanel })),
  }),
  // The Tasks page's "all agents in one place" strip (agent_board_status): one status per agent task, who waits for you, files two tasks share (pages/AgentBoardSurface.tsx).
  viewSurface({
    ...named("agent-board", "כל הסוכנים", "All agents", "agent_board_status"),
    card: () => import("./pages/AgentBoardSurface").then((m) => ({ default: m.AgentBoardCard })),
    panel: () => import("./pages/AgentBoardSurface").then((m) => ({ default: m.AgentBoardPanel })),
  }),
  // An agent task's review pane (task_review_status): changed files, a diff per file, Approve / Reject / Ask for changes (pages/ReviewSurface.tsx).
  viewSurface({
    ...named("task-review", "סקירת שינויים", "Review changes", "task_review_status"),
    card: () => import("./pages/ReviewSurface").then((m) => ({ default: m.ReviewCard })),
    panel: () => import("./pages/ReviewSurface").then((m) => ({ default: m.ReviewPanel })),
  }),
  // The Logs page (logs_status): ignored-but-surging patterns and the top patterns of a log, with Keep ignoring / Stop ignoring / Show lines (pages/LogsSurface.tsx).
  viewSurface({
    ...named("logs", "יומנים", "Logs", "logs_status"),
    card: () => import("./pages/LogsSurface").then((m) => ({ default: m.LogsCard })),
    panel: () => import("./pages/LogsSurface").then((m) => ({ default: m.LogsPanel })),
  }),
  // Settings › Privacy's "My Tailscale network" (own_network_status): which *.ts.net machines are the user's own; the
  // panel saves the name, the phone too (settings/OwnNetwork.tsx).
  viewSurface({
    ...named("own-network", "רשת ה-Tailscale שלי", "My Tailscale network", "own_network_status"),
    card: () => import("./settings/OwnNetwork").then((m) => ({ default: m.OwnNetworkCard })),
    panel: () => import("./settings/OwnNetwork").then((m) => ({ default: m.OwnNetworkPanel })),
  }),
  // The Processor card's models in memory (processor_status): each llama-server with its memory and who loaded it, the
  // "Keep models loaded" switch and the idle minutes; Stop for one that is not KesherAI's (ModelLifecycle.tsx).
  viewSurface({
    ...named("processor", "מודלים בזיכרון", "Models in memory", "processor_status"),
    card: () => import("./ModelLifecycle").then((m) => ({ default: m.ProcessorSurfaceCard })),
    panel: () => import("./ModelLifecycle").then((m) => ({ default: m.ProcessorSurfacePanel })),
  }),
  // My devices' laptop guard (device_target_status, CH-15): where heavy work runs and why, each computer's memory,
  // graphics memory and power; the panel checks another kind of job (DeviceTarget.tsx; the header badge opens it too).
  viewSurface({
    ...named("device-target", "איפה רצה עבודה כבדה", "Where heavy work runs", "device_target_status"),
    card: () => import("./DeviceTarget").then((m) => ({ default: m.DeviceTargetCard })),
    panel: () => import("./DeviceTarget").then((m) => ({ default: m.DeviceTargetPanel })),
  }),
  // The weekly schedules (schedule_status `which`: autonomous work hours, update hours, quiet hours) by days and hours,
  // edited with the shared WeeklyScheduleEditor; the card shows the "next change" line (settings/ScheduleSurface.tsx).
  viewSurface({
    ...named("schedule", "לוזים: עבודה, עדכונים ושקט", "Schedules: work, updates, quiet", "schedule_status"),
    card: () => import("./settings/ScheduleSurface").then((m) => ({ default: m.ScheduleCard })),
    panel: () => import("./settings/ScheduleSurface").then((m) => ({ default: m.SchedulePanel })),
  }),
  // Settings › Computer's "After a Windows update" (computer_help_status): when the PC was down lately and why, and the
  // owner's own steps so Windows finishes updates and signs in by itself (settings/ComputerHelp.tsx; words only).
  viewSurface({
    ...named("computer-help", "אחרי עדכון של Windows", "After a Windows update", "computer_help_status"),
    card: () => import("./settings/ComputerHelp").then((m) => ({ default: m.ComputerHelpCard })),
    panel: () => import("./settings/ComputerHelp").then((m) => ({ default: m.ComputerHelpPanel })),
  }),
  viewSurface({
    ...named("question-box", "תיבת שאלות", "Question box", "question_box"),
    card: () => import("./QuestionBox").then((m) => ({ default: m.QuestionBoxCard })),
    panel: () => import("./QuestionBox").then((m) => ({ default: m.QuestionBoxPanel })),
  }),
  ...(Object.keys(EDITOR_SURFACE) as EditorId[]).map(editorSurface),
];

/** What is installed: the parts and whether each is on, and the plugin pages that are loaded. */
export interface Installed {
  parts: ReadonlyArray<{ id: string; on: boolean }>;
  pluginPages: ReadonlyArray<{ pluginId: string }>;
  /** The `ui.surfaces` of the active plugins (plugin-surfaces.ts); each registers as its own surface. */
  pluginSurfaces?: readonly PluginSurfaceDecl[];
}

/**
 * The surfaces to register: those with no part, and those whose part is on and whose plugin page is loaded. A part
 * the server does not list counts as on (as `partOn` does).
 *
 * @param defs - The surfaces to choose from.
 * @param inst - What the server reports as installed.
 * @returns The registered surfaces, in order.
 */
export function buildSurfaces(defs: readonly ChatSurface[], inst: Installed): ChatSurface[] {
  const off = new Set(inst.parts.filter((p) => !p.on).map((p) => p.id));
  const plugins = new Set(inst.pluginPages.map((p) => p.pluginId));
  const own = defs.filter((s) => (!s.part || !off.has(s.part)) && (!s.plugin || plugins.has(s.plugin)));
  const fromPlugins = (inst.pluginSurfaces ?? []).map(pluginSurface);
  // Remember them: the card and the panel shell find a surface by id, and plugin surfaces are not in BUILT_IN.
  pluginSurfaceList = fromPlugins;
  return [...own, ...fromPlugins];
}

/** The plugin surfaces of the last {@link buildSurfaces} (what the card and panel shell look up besides BUILT_IN). */
let pluginSurfaceList: readonly ChatSurface[] = [];

/**
 * A surface by id: a built-in one, or one a plugin declared (`<plugin>:<surface>`).
 *
 * @param id - The surface's id.
 * @returns The surface, or undefined.
 */
export function findSurface(id: string): ChatSurface | undefined {
  return BUILT_IN.find((s) => s.id === id) ?? pluginSurfaceList.find((s) => s.id === id);
}

/** The built-in surfaces' readers (surface-readers.ts) once loaded. */
let readers: Readonly<Record<string, SurfaceReader>> | undefined;
let loadingReaders: Promise<void> | undefined;
const readerListeners = new Set<() => void>();

/**
 * Loads the built-in surfaces' readers (what each tool step made, the selection messages) on first use, once. A failed
 * load (the phone lost the PC for a moment) is tried again on the next call.
 *
 * @returns Resolves when they are loaded.
 */
export function loadSurfaceReaders(): Promise<void> {
  loadingReaders ??= import("./surface-readers").then(
    (m) => {
      readers = m.READERS;
      for (const f of readerListeners) f();
    },
    (e: unknown) => {
      loadingReaders = undefined;
      throw e;
    },
  );
  return loadingReaders;
}

/** @returns Whether the readers are loaded (until then {@link itemFromResult} finds nothing). */
export function surfaceReadersReady(): boolean {
  return readers !== undefined;
}

/**
 * Hears when the readers have loaded (useSyncExternalStore's shape).
 *
 * @param f - Called once they are loaded.
 * @returns Stops hearing.
 */
export function onSurfaceReaders(f: () => void): () => void {
  readerListeners.add(f);
  return () => readerListeners.delete(f);
}

/**
 * The chat message for a part the user selected in a surface's panel.
 *
 * @param s - The surface; `p` the selection.
 * @returns The message, or undefined when the surface has none or the readers are not loaded yet.
 */
export function surfaceSelection(s: ChatSurface, p: SurfaceSelection): string | undefined {
  return (s.selection ?? readers?.[s.id]?.selection)?.(p);
}

/**
 * The item a tool step made or opened, by the first registered surface that recognises it.
 *
 * @param list - The registered surfaces.
 * @param tool - The tool's name; `ok` and `output` its result; `extra` what the step carries besides its text (its picture ids).
 * @returns The item with its surface, or undefined.
 */
export function itemFromResult(list: readonly ChatSurface[], tool: string, ok: boolean, output: string, extra?: ResultExtra): SurfaceItem | undefined {
  // Until the built-in readers are loaded nothing is read (not even plugin surfaces), so the first match never
  // depends on load timing; the load starts here and its listeners re-render the chat (useSurfaces).
  if (!readers) {
    void loadSurfaceReaders().catch(() => undefined);
    return undefined;
  }
  for (const s of list) {
    const it = (s.fromResult ?? readers[s.id]?.fromResult)?.(tool, ok, output, extra);
    if (it) return { surface: s.id, ...it };
  }
  return undefined;
}

/**
 * The made-media ids of a tool step's result, in the shape `fromResult` takes (undefined when it made none).
 *
 * @param r - The step's result (`assetIds`, `videoIds`, `audioIds`, and a tool's `surface` data).
 * @returns The ids it made (and its surface data), or undefined.
 */
export function resultExtra(r?: ResultExtra): ResultExtra | undefined {
  if (!r) return undefined;
  const out: ResultExtra = {
    ...(r.assetIds?.length ? { assetIds: r.assetIds } : {}),
    ...(r.videoIds?.length ? { videoIds: r.videoIds } : {}),
    ...(r.audioIds?.length ? { audioIds: r.audioIds } : {}),
    ...(r.surface && typeof r.surface.kind === "string" ? { surface: r.surface } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/** Where "Open in chat" goes for a file: a registered surface, the part to install first, or nothing. */
export type OpenTarget = { surface: ChatSurface } | { install: string; surface: ChatSurface } | undefined;

/**
 * Which surface opens a chat file, by its type.
 *
 * @param defs - Every known surface ({@link BUILT_IN}).
 * @param list - The registered ones.
 * @param name - The file's name or path.
 * @returns The registered surface; else a known one whose part is off, with the part to offer installing; else
 *   undefined (no installed tool opens this type).
 */
export function openTarget(defs: readonly ChatSurface[], list: readonly ChatSurface[], name: string): OpenTarget {
  const on = list.find((s) => s.fileTypes?.test(name));
  if (on) return { surface: on };
  const off = defs.find((s) => s.part && s.fileTypes?.test(name));
  return off?.part ? { install: off.part, surface: off } : undefined;
}

/** The first line of `open_in_chat`'s result: "Opened in the chat: <path or #/docs/<id>>". */
const OPENED = /^Opened in the chat: (.+)$/m;

/**
 * The chat file the agent opened with `open_in_chat` (items such as `#/docs/<id>` are the doc surfaces' own).
 *
 * @param tool - The tool's name; `ok` and `output` its result.
 * @returns The file's path inside the chat's folder, or undefined.
 */
export function openedFile(tool: string, ok: boolean, output: string): string | undefined {
  if (tool !== "open_in_chat" || !ok) return undefined;
  const p = OPENED.exec(output)?.[1]?.trim();
  return p && !p.startsWith("#/") ? p : undefined;
}
