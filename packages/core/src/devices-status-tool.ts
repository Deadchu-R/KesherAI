/**
 * The chat's view of Settings › Phone › Paired devices (`paired_devices_status`, read only). Removing or revoking a
 * device stays on that screen on the computer. Keys, addresses and emails never reach the model.
 */
import type { AgentTool } from "@kesher/agent";
import type { BlockedDevice } from "./device-keys.js";

/** What the tool reads of the paired devices. */
export interface PairedDevicesView {
  devices: Array<{ name: string; createdAt: string; lastSeen?: string; scope?: string }>;
  blocked: BlockedDevice[];
  /** "Only paired devices" is on: the shared token alone does not open the internet link. */
  devicesOnly: boolean;
}

const day = (iso: string) => iso.slice(0, 10);

/**
 * The paired devices as text.
 *
 * @param v - The devices, or undefined before remote access is set up.
 */
export function pairedDevicesText(v: PairedDevicesView | undefined): string {
  if (!v) return "The paired devices are not ready yet.";
  const lines = [v.devices.length ? `${v.devices.length} paired devices:` : "No paired devices."];
  for (const d of v.devices) lines.push(`- ${d.name}${d.scope ? ` (${d.scope} only)` : ""}: paired ${day(d.createdAt)}, ${d.lastSeen ? `last seen ${day(d.lastSeen)}` : "never seen"}`);
  if (v.blocked.length) lines.push(`Revoked and blocked: ${v.blocked.map((b) => `${b.name} (${day(b.at)})`).join(", ")}.`);
  lines.push(`"Only paired devices" is ${v.devicesOnly ? "on" : "off"}. To remove or revoke a device: Settings › Phone › Paired devices, on the computer.`);
  return lines.join("\n");
}

/**
 * The tool.
 *
 * @param view - Reads the paired devices.
 * @returns `paired_devices_status`.
 */
export function devicesStatusTools(view: () => PairedDevicesView | undefined): AgentTool[] {
  return [
    {
      risk: "read",
      spec: { name: "paired_devices_status", description: "Lists the devices paired with this computer (name, when paired, last seen) and the revoked ones. Read only.", inputSchema: { type: "object", properties: {} } },
      async run() {
        return { output: pairedDevicesText(view()) };
      },
    },
  ];
}
