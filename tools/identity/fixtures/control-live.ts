/**
 * MC1.4: what control-live.ts answers for made-up logs, tool names, delays and watching screens. Writes
 * `control-live.jsonl`; `kesher-core/tests/control_live.rs` must answer the same.
 * Regenerate: `node --conditions=source --import tsx tools/identity/fixtures/control-live.ts`.
 */
import { ControlWatchers, controlNoteDelay, isControlTool, mergeControlLog } from "../../../packages/core/src/control-live.js";
import { writeGolden } from "../golden.mjs";

const at = (s: number) => new Date(Date.UTC(2026, 10, 21, 10, 0, 0) + s * 1000).toISOString();
const browser = [
  { at: at(1), tool: "browser_click", site: "a.example", target: 'button "Go"', ok: true },
  { at: at(3), tool: "browser_type", ok: false, note: "denied" },
  { at: at(5), tool: "stop", ok: true, note: "Stopped by the user" },
  { at: at(20), tool: "browser_read", site: "", ok: true },
];
const computer = [
  { at: at(3), conversationId: "c", action: "click", app: "notepad", ok: false, note: "denied" },
  { at: at(5.1), conversationId: "-", action: "stop", app: "", ok: true },
  { at: at(9), conversationId: "-", action: "stop", app: "", ok: true },
];
const merges = [40, 3, 1].map((n) => ({ part: "merge", browser: browser.map((a) => ({ ...a, at: Date.parse(a.at) })), computer: computer.map((a) => ({ ...a, at: Date.parse(a.at) })), n, out: mergeControlLog(browser, computer, n) }));
const tools = ["browser_click", "computer_tree", "run_command", "browser", "xbrowser_click", "computer_"].map((name) => ({ part: "tool", name, out: isControlTool(name) }));
const delays = [-5, 0, 3, 10, 60].map((waiting) => ({ part: "delay", waiting, out: controlNoteDelay(waiting) }));

const watchers = new ControlWatchers();
const watching = (chat: string, now: number) => ({ part: "watching", chat, now, out: watchers.watching(chat, now) });
const mark = (chats: string[], now: number) => {
  watchers.mark(chats, now);
  return { part: "mark", chats, now };
};
const screens = [
  mark(["c1", "../x", "", "a".repeat(81), "שלום"], 1000),
  ...["c1", "../x", "", "a".repeat(81), "שלום", "c2"].map((c) => watching(c, 1000)),
  watching("c1", 12_999),
  watching("c1", 13_000),
  mark(["*"], 20_000),
  watching("c2", 20_001),
  mark(Array.from({ length: 51 }, (_, i) => `n${i}`), 40_000),
  watching("n49", 40_000),
  watching("n50", 40_000),
];

writeGolden("control-live", [...merges, ...tools, ...delays, ...screens]);
