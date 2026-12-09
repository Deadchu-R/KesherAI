/**
 * The chat's `connector_tools_status` tool: opens the "connector-tools" card (apps/web/src/ConnectorTools.tsx), the
 * same page as Settings > Connector: which areas of KesherAI's tools other AI apps may use, the calls waiting for the
 * owner's yes, and the live action log. The tool changes nothing: the switches and the Allow / Deny buttons act through
 * their own API calls (`/api/connector-tools/...`), never a chat message. Read only.
 */
import type { AgentTool } from "@kesher/agent";

/**
 * @returns `connector_tools_status` (read only).
 */
export function connectorToolsTools(): AgentTool[] {
  return [
    {
      risk: "read",
      spec: {
        name: "connector_tools_status",
        description: "Shows the Connector page as a card: which areas of KesherAI's tools (design, 3D, sound, pictures, video, game engines, study) other AI apps such as Claude or Gemini may use through MCP, with an on/off switch per area, the calls waiting for the owner's yes, and the live log of what they asked. Use it when the user asks what other apps can do in KesherAI or wants to let one in.",
        inputSchema: { type: "object", properties: {} },
      },
      async run() {
        return { output: "The card shows the areas with their switches, the calls waiting for the owner's yes (Allow / Deny) and the log. The owner changes them there; nothing was changed.", surface: { kind: "connector-tools", data: { at: Date.now() } } };
      },
    },
  ];
}
