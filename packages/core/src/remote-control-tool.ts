/**
 * The chat's `remote_control_status` tool (remote control of the PC with several monitors, as a chat surface): whether
 * controlling this computer from the phone is on and how many monitors it has, as one read-only answer in any chat.
 * Its result opens the "remote-control" surface (apps/web/src/RemoteSurface.tsx): a card in the message and a panel
 * with the same page as `#/remote` (monitor picker, live picture, taps, keys). The page acts by itself through
 * `/api/remote-desktop/*`; the tool only names the state. It never starts a session, moves the mouse or reads the
 * screen: control needs the PIN (or the owner's approval) on the phone, as before.
 */
import type { AgentTool } from "@kesher/agent";

/** What the tool reads. */
export interface RemoteControlStatusDeps {
  /** Whether "Allow control from the phone" is on, and whether a PIN is set. */
  settings: () => { enabled: boolean; hasPin: boolean };
  /** The monitors now (labels only). */
  monitors: () => Array<{ index: number; label: string; primary: boolean }>;
  /** Which capture path is switched on: `native` (GPU H.264, one monitor at a time) or `jpeg`. */
  capture?: () => "native" | "jpeg";
  /** The saved `remoteDesktop.defaultMonitor` (a monitor id, "primary" or "all"). */
  defaultMonitor?: () => string | undefined;
  /** The clock (ms). */
  now?: () => number;
}

/**
 * The state as short English text for the model (the card shows the owner's language).
 *
 * @param on - Whether control from the phone is on.
 * @param hasPin - Whether a PIN is set.
 * @param monitors - The monitors now.
 */
export function remoteControlText(on: boolean, hasPin: boolean, monitors: ReadonlyArray<{ index: number; label: string; primary: boolean }>, capture: "native" | "jpeg" = "jpeg", defaultMonitor = "primary"): string {
  const mons = monitors.length ? `${monitors.length} monitor${monitors.length === 1 ? "" : "s"}: ${monitors.map((m) => `${m.index}${m.primary ? " (main)" : ""} ${m.label}`).join(", ")}.` : "Monitors: unknown (the desktop app gives the list).";
  const path = capture === "native" ? " Picture: hardware H.264 from the graphics card (JPEG when a view cannot use it)." : "";
  const first = defaultMonitor === "primary" ? "" : ` The phone opens on ${defaultMonitor === "all" ? "all monitors" : `monitor id ${defaultMonitor}`} (change_setting remoteDesktop.defaultMonitor: an id, primary or all).`;
  if (!on) return `Control of this computer from the phone is off. ${mons}`;
  return `Control from the phone is on${hasPin ? "" : " but no PIN is set yet"}. The phone picks a monitor, sees it live and taps on it. ${mons}${first}${path}`;
}

/**
 * The tool.
 *
 * @param d - Where the settings and monitors come from.
 * @returns `remote_control_status` (read only).
 */
export function remoteControlTools(d: RemoteControlStatusDeps): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "remote_control_status",
        description: "Shows remote control of this computer from the phone: whether it is on, the monitors, and the live screen with the monitor picker, trackpad mode, 'pull the focused window here' and 'follow the cursor'. The card opens the same page as Remote in Settings. Read only: it does not start a session or touch the screen.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        const at = (d.now ?? Date.now)();
        const s = d.settings();
        let monitors: ReturnType<RemoteControlStatusDeps["monitors"]> = [];
        try {
          monitors = d.monitors();
        } catch {
          // no monitor list: the text says so
        }
        return { output: remoteControlText(s.enabled, s.hasPin, monitors, d.capture?.() ?? "jpeg", d.defaultMonitor?.() ?? "primary"), surface: { kind: "remote-control", data: { at, monitors: monitors.length, capture: d.capture?.() ?? "jpeg" } } };
      },
    },
  ];
}
