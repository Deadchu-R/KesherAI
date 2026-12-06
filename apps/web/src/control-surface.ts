/**
 * The computer-control chat surface (surfaces.ts; design ChatControlSurface): the logic of its card and panel, with no
 * React and no network so it is tested on its own. The panel is `ControlLive` (the live view, the steps list and Stop;
 * ControlLive.tsx); on the phone it is view + ask.
 */

/** The agent tools that act on the computer. */
export const CONTROL_TOOLS = /^computer_[a-z_]+$/;

/** The browser tools that show a page the user can watch live (the pane or Chrome): going to, clicking, typing, scrolling, looking. The ones that only read or measure (`browser_read`, `_eval`, `_network`, `_console`, `_wait`) open nothing. */
export const BROWSER_LIVE_TOOLS = /^browser_(open|navigate|back|forward|reload|click|click_at|type|press_key|scroll|select|hover|upload|screenshot|snapshot|find_visual|tabs|close_tab|dialog|emulate)$/;

/** The one item a chat has for it (a chat controls one computer): its id. */
export const CONTROL_ITEM = "live";

/**
 * The control item a tool step makes: any successful `computer_*` step, or `browser_*` step with a live view, opens the
 * same single item (the panel's live view picks the pane, Chrome or the computer by itself).
 *
 * @param tool - The tool's name.
 * @param ok - Whether the step worked.
 * @returns The item, or undefined (another tool or a failed step).
 */
export function controlFromResult(tool: string, ok: boolean): { kind: string; id: string; title: string } | undefined {
  return ok && (CONTROL_TOOLS.test(tool) || BROWSER_LIVE_TOOLS.test(tool)) ? { kind: "control", id: CONTROL_ITEM, title: "Computer control" } : undefined;
}

/** One action of the live log as the server gives it (`GET /api/control/live`, control-live-view.ts `LiveState`). */
export interface CardStep {
  at: string;
  kind: "browser" | "computer";
  action: string;
  where?: string;
  target?: string;
  ok: boolean;
}

/**
 * What the live card in the message shows (design "Browser step control card"): the current step with its page, and
 * the steps before it, newest first.
 *
 * @param log - The live log, oldest first.
 * @param before - How many earlier steps to list (the board shows 3).
 * @returns The current step (undefined when there is none yet) and up to `before` earlier ones.
 */
export function cardSteps<T extends CardStep>(log: readonly T[], before = 3): { now?: T; recent: T[] } {
  const now = log.at(-1);
  return now ? { now, recent: log.slice(Math.max(0, log.length - 1 - before), -1).reverse() } : { recent: [] };
}

/**
 * The message "Ask about this" sends: the question, with a note of which screen it is about.
 *
 * @param question - What the user typed.
 * @param he - Write the note in Hebrew.
 * @param goal - The running task's goal, when there is one.
 * @returns The chat message.
 */
export function controlAskMessage(question: string, he: boolean, goal?: string): string {
  const g = goal?.trim().slice(0, 200);
  const head = he ? `על מה שקורה עכשיו במחשב${g ? ` (המשימה: ${g})` : ""}:` : `About what is on the computer now${g ? ` (task: ${g})` : ""}:`;
  return `${head}\n\n${question.trim()}`;
}
