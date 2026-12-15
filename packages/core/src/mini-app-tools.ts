import type { AgentTool } from "@kesher/agent";
import { openMiniAppStore, type MiniAppStore } from "./mini-app-store.js";

/** The page the result names, so the chat shows it as a card (page-surface.ts on the interface's side). */
const SEES_IT = "The user sees it at #/mini-apps";

/**
 * The chat's tool for the installed mini-apps: it lists them and opens their page inside the chat. Updating, going
 * back a version and uninstalling stay the user's own taps on that page.
 *
 * @param d.root - KesherAI's data folder.
 * @param d.open - Opens the store (tests pass their own).
 */
export function miniAppTools(d: { root: string; open?: (root: string) => Promise<MiniAppStore> }): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "mini_apps_list",
        description: "Lists the mini-apps installed in KesherAI (name, version, permission, pages) and opens their page in the chat, where the user runs, updates, rolls back or uninstalls one. Use it when the user asks for their mini-apps or to open one. Read only.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const store = await (d.open ?? openMiniAppStore)(d.root);
        try {
          const apps = store.list();
          const lines = apps.map(({ manifest: m, currentVersion }) => `- ${m.name} (version ${currentVersion}, ${m.permission}): ${m.pages.map((p) => p.title).join(", ") || "no pages"}`);
          return { output: `${apps.length ? `${apps.length} installed:\n${lines.join("\n")}` : "No mini-apps are installed."}\n${SEES_IT}` };
        } finally {
          store.close();
        }
      },
    },
  ];
}
