/**
 * Pages in the chat: a Study page, the whiteboard (Canvas) and a plugin's page or panel open from a card in the chat
 * into the side panel / full screen, reusing the page itself as the panel's content (PagePanel.tsx). Pure (no React):
 * which address a tool step or `open_in_chat` named, and what to call it. Over remote it is the same: the phone gets
 * the page from the PC and the panel is full screen there.
 */
import type { ChatSurface } from "./surfaces";

/** The kinds of page the surface opens. */
export type PageKind = "study" | "canvas" | "plugin-page" | "plugin-panel" | "app";

// --- Group 3: editable lists (Memory, Knowledge, Libraries, Personas, Prompts). The page opens as it is, with its search and
// view on the phone; what needs the PC stays as the page already does it. ---
const LIST_PAGES: Readonly<Record<string, { he: string; en: string }>> = {
  memory: { he: "זיכרון", en: "Memory" },
  knowledge: { he: "ידע", en: "Knowledge" },
  libraries: { he: "ספריות", en: "Libraries" },
  personas: { he: "פרסונות", en: "Personas" },
  prompts: { he: "פרומפטים", en: "Prompts" },
};

// --- Group 4: tools with their own editing. Each page loads lazily, only when its card is opened (PagePanel.tsx). ---
const TOOL_PAGES: Readonly<Record<string, { he: string; en: string }>> = {
  browser: { he: "דפדפן", en: "Browser" },
  travel: { he: "טיולים", en: "Travel" },
  translate: { he: "תרגום", en: "Translate" },
  compare: { he: "השוואה", en: "Compare" },
  pipelines: { he: "צינורות", en: "Pipelines" },
  nodes: { he: "צמתים", en: "Nodes" },
  batch: { he: "תמונות באצווה", en: "Batch images" },
  bank: { he: "בנק", en: "Bank" },
  "claude-import": { he: "ייבוא מ-Claude", en: "Import from Claude" },
  lens: { he: "עדשה", en: "Lens" },
  ideas: { he: "רעיונות", en: "Ideas" },
  design: { he: "עיצוב", en: "Design" },
};

// --- Group 2: settings-type pages. They open as their page; a PC-only action inside one is hidden or explained by the page
// itself on the phone (isRemote), so none of them fails there. Settings also opens one section: #/settings/<section>. ---
const SETTINGS_PAGES: Readonly<Record<string, { he: string; en: string }>> = {
  models: { he: "מודלים", en: "Models" },
  parts: { he: "חלקי KesherAI", en: "Parts" },
  connections: { he: "חיבורים", en: "Connections" },
  plugins: { he: "תוספים", en: "Plugins" },
  settings: { he: "הגדרות", en: "Settings" },
  remote: { he: "שלט מרחוק", en: "Remote" },
};

/** The sections of Settings that may be named after `#/settings/` (the ids in pages/Settings.tsx; a test keeps them equal). */
export const SETTINGS_SECTIONS: readonly string[] = [
  "general", "chats", "agents", "approvals", "inbox", "study", "scheduled", "travel", "notifications", "appearance",
  "keyboard", "computer", "privacy", "phone", "accounts", "business", "developers",
];

// --- Group 5: PC-only or platform pages. `PC_ONLY_ON_PHONE` says which of them become a card on the phone. ---
const PLATFORM_PAGES: Readonly<Record<string, { he: string; en: string }>> = {
  games: { he: "משחקים", en: "Games" },
  stremio: { he: "Stremio", en: "Stremio" },
  unreal: { he: "Unreal", en: "Unreal" },
  unity: { he: "Unity", en: "Unity" },
  godot: { he: "Godot", en: "Godot" },
  training: { he: "אימון", en: "Training" },
  community: { he: "קהילה", en: "Community" },
  apps: { he: "אפליקציות", en: "Apps" },
  watch: { he: "מסך חי", en: "Watch" },
  inbox: { he: "תיבת התראות", en: "Inbox" },
};

/**
 * The pages that only work on the PC itself (they run an editor, a game or a trainer there), each with what it is, in
 * one line. Over remote (the phone) their chat panel is a small card with "open on the PC" instead of a page that
 * fails. Not here, because the page itself already works over remote: Stremio (opens the web player), Godot (its
 * remote view), Apps (a launcher) and Inbox (approvals, the phone's own tab).
 */
export const PC_ONLY_ON_PHONE: Readonly<Record<string, { he: string; en: string }>> = {
  games: { he: "פרויקטי המשחקים במחשב: עורך פתוח או סגור, סנכרון והתנגשויות.", en: "The game projects on the PC: editor open or closed, sync and conflicts." },
  unreal: { he: "ה-Blueprints של Unreal, דרך העורך שפתוח במחשב.", en: "Unreal Blueprints, through the editor open on the PC." },
  unity: { he: "פרויקטי Unity, דרך העורך שפתוח במחשב.", en: "Unity projects, through the editor open on the PC." },
  training: { he: "אימון LoRA מהתמונות שלך, על כרטיס המסך של המחשב.", en: "Training a LoRA from your pictures, on the PC's graphics card." },
  community: { he: "חנות הקהילה: התקנה של תוספים וחלקים במחשב.", en: "The community store: installing plugins and parts on the PC." },
  watch: { he: "המסך של המחשב בזמן אמת, ומה שהסוכן עושה בו.", en: "The PC's screen live, and what the agent does on it." },
};

/**
 * What the chat panel shows for an app page on this device.
 *
 * @param ref - The page address (`#/games`).
 * @param remote - The page is open from another device (the phone), not on the PC itself.
 * @returns "open-on-pc" for a PC-only page over remote, otherwise "page".
 */
export function phoneDecision(ref: string, remote: boolean): "page" | "open-on-pc" {
  return remote && Object.hasOwn(PC_ONLY_ON_PHONE, ref.replace(/^#\//, "").split("/")[0]!) ? "open-on-pc" : "page";
}

/**
 * Read-only app pages that open in the chat as they are (no props, nothing to edit): their address and name. The
 * pages with their own editing (Models, Memory, Settings, Tasks…) are not here; see WORK_LIST "Every page in the chat".
 */
export const APP_PAGES: Readonly<Record<string, { he: string; en: string }>> = {
  usage: { he: "שימוש", en: "Usage" },
  health: { he: "בריאות המערכת", en: "Health" },
  logs: { he: "יומן", en: "Logs" },
  research: { he: "מחקרים", en: "Research" },
  updates: { he: "עדכונים", en: "Updates" },
  downloads: { he: "הורדות", en: "Downloads" },
  "task-inbox": { he: "תיבת משימות", en: "Task inbox" },
  runs: { he: "ריצות", en: "Runs" },
  tasks: { he: "משימות", en: "Tasks" },
  "self-work": { he: "עבודה עצמית", en: "Self-work" },
  scheduled: { he: "מתוזמנים", en: "Scheduled" },
  archived: { he: "ארכיון", en: "Archived" },
  "chat-reports": { he: "דוחות צ'אט", en: "Chat reports" },
  day: { he: "יום", en: "Day" },
  ...SETTINGS_PAGES,
  ...PLATFORM_PAGES,
  ...LIST_PAGES,
  ...TOOL_PAGES,
};

/** The app pages' routes as a regex alternative (every key of APP_PAGES, so a new page needs no regex edit). */
const APP_ROUTES = Object.keys(APP_PAGES).join("|");

/** What is allowed after `#/study`, `#/canvas`, `#/p` and `#/panel`: path pieces only (no query, so a link cannot hand a page a file). */
const REF = new RegExp(`^#\\/(study|canvas|p|panel|${APP_ROUTES})((?:\\/[\\w-](?:[\\w.-]{0,78}[\\w-])?){0,4})$`);
/** The lines of a result that name an address to show: "Opened in the chat: <ref>" and "The user sees it at <ref>". */
const NAMED = new RegExp(`(?:Opened in the chat: |sees it at )(#\\/(?:study|canvas|p|panel|${APP_ROUTES})(?:\\/[\\w-](?:[\\w.-]{0,78}[\\w-])?){0,4})(?![\\w/.-])`);

/**
 * Which page an address opens.
 *
 * @param ref - `#/study[/<course>…]`, `#/canvas/<id>`, `#/p/<plugin>/<page>` or `#/panel/<plugin>/<panel>`.
 * @returns The kind and the clean address, or undefined for anything else (another route, a query, a list of canvases).
 */
export function parsePageRef(ref: string): { kind: PageKind; ref: string } | undefined {
  const m = REF.exec(ref.trim());
  if (!m) return undefined;
  const n = (m[2] ?? "").split("/").length - 1;
  if (m[1]! in APP_PAGES) {
    if (n === 0) return { kind: "app", ref: ref.trim() };
    // Settings alone may name one known section; every other app page has no sub-route.
    return m[1] === "settings" && n === 1 && SETTINGS_SECTIONS.includes(m[2]!.slice(1)) ? { kind: "app", ref: ref.trim() } : undefined;
  }
  if (m[1] === "study") return { kind: "study", ref: ref.trim() };
  if (m[1] === "canvas" && n === 1) return { kind: "canvas", ref: ref.trim() };
  if (m[1] === "p" && n === 2) return { kind: "plugin-page", ref: ref.trim() };
  if (m[1] === "panel" && n === 2) return { kind: "plugin-panel", ref: ref.trim() };
  return undefined;
}

/**
 * The page an in-app link names, when the model wrote the link in its own text (`[Lecture 3](#/study/bio/l3)`): the
 * item that opens it in the chat's panel, or undefined for any other link (another route, a web address).
 *
 * @param href - The link's address.
 * @param hash - The current address: only inside a chat (`#/c/<id>`) does a link open in the panel.
 * @returns The item (with the chat's id), or undefined.
 */
export function pageLinkItem(href: string, hash: string): { surface: "page"; kind: PageKind; id: string; convId: string } | undefined {
  const chat = /^#\/c\/([^/?#]+)/.exec(hash)?.[1];
  if (!chat || !href.startsWith("#/")) return undefined;
  const p = parsePageRef(href.split("?")[0]!);
  return p ? { surface: "page", kind: p.kind, id: p.ref, convId: chat } : undefined;
}

/** A result that says where the user sees a page. */
const SEES_IT = new RegExp(`sees it at #\\/(study|canvas|p|panel|${APP_ROUTES})\\b`);

/**
 * The page a tool step opened or named, from its result.
 *
 * @param tool - The tool's name (any tool may name a page).
 * @param ok - The step succeeded.
 * @param output - Its result text.
 * @returns The item without its surface (the card and panel name it in the user's language), or undefined.
 */
export function pageFromResult(tool: string, ok: boolean, output: string): { kind: PageKind; id: string } | undefined {
  if (!ok || (tool !== "open_in_chat" && !SEES_IT.test(output))) return undefined;
  const ref = NAMED.exec(output)?.[1];
  const page = ref ? parsePageRef(ref) : undefined;
  return page ? { kind: page.kind, id: page.ref } : undefined;
}

/**
 * A short name for a page, for its card and the panel's bar.
 *
 * @param kind - The kind; `ref` - the address; `lang` - `he` or `en`.
 * @returns For example "Study" or "Canvas", with the plugin and page id for a plugin's.
 */
export function pageTitle(kind: PageKind, ref: string, lang: "he" | "en"): string {
  const parts = ref.split("/").slice(2);
  if (kind === "app") return APP_PAGES[ref.slice(2).split("/")[0]!]?.[lang] ?? ref;
  if (kind === "study") return lang === "he" ? "לימוד" : "Study";
  if (kind === "canvas") return lang === "he" ? "קנבס" : "Canvas";
  return `${parts[0] ?? ""} / ${parts[1] ?? ""}`;
}

/** The surface for Study pages, the whiteboard and plugin pages and panels (PagePanel.tsx). */
export const PAGE_SURFACE: ChatSurface = {
  id: "page",
  title: { he: "עמוד", en: "Page" },
  kinds: ["study", "canvas", "plugin-page", "plugin-panel", "app"],
  fromResult: (tool, ok, output) => pageFromResult(tool, ok, output),
  card: () => import("./PagePanel").then((m) => ({ default: m.PageCard })),
  panel: () => import("./PagePanel").then((m) => ({ default: m.PagePanel })),
  panelClass: "page-panel",
  tools: [],
  // Study and the whiteboard are built for touch; a plugin page works as its manifest says (its own surface when it needs more).
  phone: "edit",
  versions: "none",
};
