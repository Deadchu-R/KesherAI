/** The three engines a workspace opens. */
export type WorkspaceEngine = "unity" | "unreal" | "godot";

/** The panes of the workspace, in tab order. */
export const WORKSPACE_TABS = ["scene", "view", "code"] as const;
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
