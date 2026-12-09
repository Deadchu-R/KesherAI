/**
 * The chat's `watch_notification_test` tool: opens the "watch-notify-test" card (apps/web/src/WatchNotifyTest.tsx),
 * which has the "Send test notification" button and the three-step result. The tool itself sends nothing: the button
 * acts through its own API call (`POST /api/notifications/watch-test`), never a chat message, so a test is always
 * something the owner pressed. Read only.
 */
import type { AgentTool } from "@kesher/agent";

/** Where the tool reads the clock from (tests move it). */
export interface WatchNotifyToolDeps {
  now?: () => number;
}

/**
 * @param d - The clock.
 * @returns `watch_notification_test` (read only).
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
  ];
}
