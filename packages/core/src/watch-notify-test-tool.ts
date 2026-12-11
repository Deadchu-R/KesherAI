/**
 * The chat's `watch_notification_test` tool: opens the "watch-notify-test" card (apps/web/src/WatchNotifyTest.tsx),
 * which has the "Send test notification" button and the three-step result. The tool itself sends nothing: the button
 * acts through its own API call (`POST /api/notifications/watch-test`), never a chat message, so a test is always
 * something the owner pressed. Read only.
 */
import type { AgentTool } from "@kesher/agent";
import { askAnswersText, type AskAnswerRecord } from "@kesher/shared";

/** Where the tools read the clock and the answers log from (tests pass their own). */
export interface WatchNotifyToolDeps {
  now?: () => number;
  /** The answers log (Notifier.answersRecent), newest first; absent: none kept. */
  answers?: () => Promise<AskAnswerRecord[]>;
}

/**
 * @param d - The clock.
 * @returns `watch_notification_test` and `device_answers_status` (both read only; the second also lists the asks answered
 *   from the watch, the phone or ntfy, the same list the card shows under the test).
 */
export function watchNotifyTools(d: WatchNotifyToolDeps = {}): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "watch_notification_test",
        description: "Shows the card for checking that KesherAI notifications reach the Wear OS watch: a 'Send test notification' button that sends a real test ask to the phone and shows three steps (queued on the computer, delivered to the phone, bridged to the watch) with what to fix when one fails. The button is pressed by the owner; this tool sends nothing.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const at = (d.now ?? Date.now)();
        return { output: "The card has a 'Send test notification' button; the owner presses it and the three steps (queued, delivered to the phone, bridged to the watch) show there. Tip: lock the phone screen first, a watch stays quiet while the phone is in use.", surface: { kind: "watch-notify-test", data: { at } } };
      },
    },
    {
      risk: "read",
      spec: {
        name: "device_answers_status",
        description: "Lists the asks (approvals, Run, task stops, questions) answered away from the screen: from the Wear OS watch, the phone app's notification or ntfy, with when, which device, how risky the ask was and whether it changed anything (the last 50 of 30 days). Opens the watch card, which shows the same list live. Never shows the step's text.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const at = (d.now ?? Date.now)();
        const list = (await d.answers?.().catch(() => [])) ?? [];
        return { output: askAnswersText(list), surface: { kind: "watch-notify-test", data: { at, answers: true } } };
      },
    },
  ];
}
