/** The three engines a workspace opens. */
export type WorkspaceEngine = "unity" | "unreal" | "godot";

/** The panes of the workspace, in tab order. */
export const WORKSPACE_TABS = ["scene", "view", "console", "materials", "animation", "graphs", "code"] as const;
export type WorkspaceTab = (typeof WORKSPACE_TABS)[number];

/**
 * The line "Open in chat" puts in the message box: names the project and the pane being looked at, so the chat's
 * engine tools start from the same place. Line breaks and brackets in names are removed (it is a one-line tag).
 *
 * @param engine - The project's engine.
 * @param name - Its name.
 * @param path - Its folder.
 * @param tab - The pane in view.
 */
export function workspaceChatLine(engine: WorkspaceEngine, name: string, path: string, tab: WorkspaceTab): string {
  const clean = (s: string) => s.replace(/[\r\n[\]]+/g, " ").replace(/\s+/g, " ").trim();
  const label = { unity: "Unity", unreal: "Unreal", godot: "Godot" }[engine];
  return `[${label} project: ${clean(name)} — ${clean(path)}; workspace pane: ${tab}] `;
}

/**
 * The next tab for an arrow key (left/right, wrapping), so the tab strip works from the keyboard.
 *
 * @param tab - The current tab.
 * @param dir - +1 for next, -1 for previous (flip it in a right-to-left page).
 */
export function nextWorkspaceTab(tab: WorkspaceTab, dir: 1 | -1): WorkspaceTab {
  const i = WORKSPACE_TABS.indexOf(tab);
  return WORKSPACE_TABS[(i + dir + WORKSPACE_TABS.length) % WORKSPACE_TABS.length]!;
}

/**
 * Pause between two frames of the workspace's live view. Slower than the scene page's own live view (about 3 a
 * second): this one sits beside other panes, and a remote phone pays for every frame in data.
 *
 * @param remote - True for a phone reaching the PC through the hub or tunnel.
 * @param failures - Failed tries in a row (the editor closed): the pause doubles each time, up to 8 seconds.
 */
export function liveIntervalMs(remote: boolean, failures = 0): number {
  const base = remote ? 1500 : 700;
  return Math.min(8000, base * 2 ** Math.min(failures, 4));
}

/** The panes that list one kind of project file, read-only. */
export type FilePane = "materials" | "animation";

/** What the file list of the inspector knows about a file. */
export interface PaneFile { path: string; kind?: string }

/**
 * Whether a project file belongs in a read-only pane. Unity is told by extension (.mat; .anim and .controller),
 * Unreal by the class its header gives ("material", "material instance", "anim sequence", "anim montage"...), and
 * Godot, whose resources all share .tres, by the word in the file name (mat/material; anim/animation).
 *
 * @param engine - The project's engine.
 * @param pane - The pane.
 * @param f - The file as the inspector lists it.
 */
export function inPane(engine: WorkspaceEngine, pane: FilePane, f: PaneFile): boolean {
  const word = pane === "materials" ? /mat(erial)?/i : /anim/i;
  if (engine === "unity") return pane === "materials" ? /\.mat$/i.test(f.path) : /\.(anim|controller)$/i.test(f.path);
  if (engine === "unreal") return word.test(f.kind ?? "");
  const name = f.path.split("/").pop() ?? "";
  return /\.(tres|material)$/i.test(name) && word.test(name);
}

/**
 * The page with the node editors of an engine (Unity's Visual Scripting and C# nodes, Unreal's Blueprints), which
 * work with the engine closed; Godot has none yet.
 *
 * @param engine - The project's engine.
 * @returns The hash route, or undefined.
 */
export function graphPage(engine: WorkspaceEngine): string | undefined {
  return engine === "unity" ? "#/unity" : engine === "unreal" ? "#/unreal" : undefined;
}
