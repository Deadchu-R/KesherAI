/**
 * Surface reader for ModuleSurface modules: maps tool results to module surface items so they can be
 * summoned in chat via @-mention or tool call. Each module has its own kind ("module-task-inbox", etc.)
 * and is triggered by its registered tools.
 */
import type { ResultExtra, SurfaceItem } from "./surfaces";

/** Map of module ids to their tool names that trigger them. */
const MODULE_TOOLS: Record<string, readonly string[]> = {
  "task-inbox": [],
  research: [],
  health: [],
  remote: ["remote_control_status"],
  editors: [],
  travel: ["flight_prices", "stay_search", "tour_search"],
  models: [],
  browser: [],
};

/**
 * Reads a tool result and returns a module surface item if the tool matches one of the registered modules.
 *
 * @param tool - The tool name.
 * @param ok - Whether the tool succeeded.
 * @param _output - The tool output text (unused).
 * @param extra - Extra data from the result (surface data).
 * @returns An Omit<SurfaceItem, "surface"> for the module, or undefined.
 */
export function moduleFromResult(tool: string, ok: boolean, _output: string, extra?: ResultExtra): Omit<SurfaceItem, "surface"> | undefined {
 if (!ok || !extra) return undefined;

 for (const [moduleId, tools] of Object.entries(MODULE_TOOLS)) {
 if (tools.includes(tool)) {
 const titleMap: Record<string, { he: string; en: string }> = {
 "task-inbox": { he: "תיבת משימות", en: "Task Inbox" },
 research: { he: "ספריית מחקר", en: "Research Library" },
 health: { he: "בריאות המחשב", en: "PC Health" },
 remote: { he: "שליטה מהטלפון", en: "Remote Control" },
 editors: { he: "עורכים", en: "Editors" },
 travel: { he: "טיולים", en: "Travel" },
 models: { he: "ניהול מודלים", en: "Model Manager" },
 browser: { he: "דפדפן", en: "Browser" },
 };
 const title = titleMap[moduleId];
 return {
 kind: "module",
 id: moduleId,
 title: title?.en ?? moduleId,
 data: extra.surface?.data ? JSON.stringify(extra.surface.data) : undefined,
 };
 }
 }

 return undefined;
}