import type { AgentTool } from "@kesher/agent";

/** Each live bridge uses the question queue belonging to its own server. */
export const pointRequests = new WeakMap<object, (target: unknown, signal: AbortSignal) => Promise<{ confirmed: boolean }>>();

/** Creates a chat confirmation tool for the given editor and its live bridge. */
export function pointTool(engine: "unity" | "unreal", bridge: object): AgentTool {
  return {
    risk: "read",
    spec: {
      name: engine + "_confirm_object",
      description: "Before selecting an object by a description such as 'the door', point at the candidate in the live editor and ask the user. Proceed only if confirmed. This does not itself select or edit anything.",
      inputSchema: { type: "object", properties: { target: { type: "string", description: "Exact object path or actor id" } }, required: ["target"] },
    },
    run: async (input, ctx) => {
      const result = await pointRequests.get(bridge)?.(input.target, ctx.signal);
      return { output: JSON.stringify({ confirmed: result?.confirmed === true }) };
    },
  };
}
