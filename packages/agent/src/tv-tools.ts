import type { AgentTool, ToolContext } from "./tools.js";
import { tvDevices, type TvCommand, type TvDeviceManager } from "./tv-device-manager.js";

/** Remote keys the TV app accepts. */
export const TV_KEYS = ["up", "down", "left", "right", "ok", "back", "home", "menu", "play_pause", "volume_up", "volume_down", "mute", "power"] as const;

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const idProp = { tv: { type: "string", description: "Which TV (its id from tv_list_devices). Empty when only one is paired." } };

function commandTool(
  m: () => TvDeviceManager,
  name: string,
  description: string,
  risk: AgentTool["risk"],
  properties: Record<string, unknown>,
  build: (input: Record<string, unknown>) => TvCommand | string,
): AgentTool {
  return {
    risk,
    spec: { name, description, inputSchema: { type: "object", properties: { ...idProp, ...properties } } },
    async run(input: Record<string, unknown>, ctx: ToolContext) {
      const cmd = build(input);
      if (typeof cmd === "string") return { output: cmd };
      try {
        return { output: (await m().command(str(input.tv) || undefined, cmd, ctx.signal)) || "Done." };
      } catch (e) {
        return { output: (e as Error).message };
      }
    },
  };
}

/**
 * The 8 TV tools, on a manager (the app's own by default): pairing (start, confirm with the PIN or a manual IP),
 * the list of TVs, and five commands (status, wake, key, open app, list apps).
 */
export function makeTvTools(m: () => TvDeviceManager = () => tvDevices): AgentTool[] {
  const pairStart: AgentTool = {
    risk: "safe",
    spec: {
      name: "tv_pair_start",
      description: "Start pairing a TV: makes a 6-hex-digit PIN and a QR code the person scans with Kesher TV on the TV. Tell the person the PIN.",
      inputSchema: { type: "object", properties: {} },
    },
    async run() {
      const p = m().startPairing();
      return { output: `PIN: ${p.pin} (valid 5 minutes). QR text: ${p.qr}\nThe person can scan the QR or type the PIN on the TV; then call tv_pair_confirm with the TV's IP address.` };
    },
  };
  const pairConfirm: AgentTool = {
    risk: "write",
    spec: {
      name: "tv_pair_confirm",
      description: "Finish pairing with the PIN, at the TV's IP address on the home network (the manual fallback when the QR cannot be used).",
      inputSchema: { type: "object", properties: { ip: { type: "string" }, pin: { type: "string", description: "6 hex digits" } }, required: ["ip", "pin"] },
    },
    async run(input, ctx) {
      try {
        const d = await m().pairWithIp(str(input.ip), str(input.pin), ctx.signal);
        return { output: `Paired "${d.name}" (${d.id}) at ${d.ip}.` };
      } catch (e) {
        return { output: (e as Error).message };
      }
    },
  };
  const list: AgentTool = {
    risk: "safe",
    spec: { name: "tv_list_devices", description: "List the paired TVs.", inputSchema: { type: "object", properties: {} } },
    async run() {
      const l = m().list();
      return { output: l.length ? l.map((d) => `${d.id}: ${d.name} (${d.ip})`).join("\n") : "No TV is paired." };
    },
  };
  return [
    pairStart,
    pairConfirm,
    list,
    commandTool(m, "tv_status", "Ask a paired TV for its state (on, standby, current app).", "read", {}, () => ({ name: "status" })),
    commandTool(m, "tv_wake", "Wake a paired TV from standby (needs 'Screenless Service' on a TCL TV).", "write", {}, () => ({ name: "wake" })),
    commandTool(m, "tv_list_apps", "List the apps installed on a paired TV.", "read", {}, () => ({ name: "list_apps" })),
    commandTool(m, "tv_key", `Press a remote key on a paired TV: ${TV_KEYS.join(", ")}.`, "write", { key: { type: "string", enum: [...TV_KEYS] } }, (i) =>
      (TV_KEYS as readonly string[]).includes(str(i.key)) ? { name: "key", args: { key: str(i.key) } } : `Unknown key. Use one of: ${TV_KEYS.join(", ")}.`,
    ),
    commandTool(m, "tv_open_app", "Open an app on a paired TV by its package name (from tv_list_apps).", "write", { app: { type: "string" } }, (i) =>
      str(i.app) ? { name: "open_app", args: { app: str(i.app) } } : "Say which app (its package name).",
    ),
  ];
}

/** The TV tools on the app's own manager. */
export const TV_TOOLS: readonly AgentTool[] = makeTvTools();
