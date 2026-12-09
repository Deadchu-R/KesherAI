/**
 * The exposure's three tools on KesherAI's own MCP server (`/mcp`): `kesher_tools` (find a tool by area, word or name,
 * with its schema), `kesher_call` (run one by name with JSON arguments) and `kesher_job` (poll or stop a call that took
 * long or waits for the owner's yes). The registry, gates and limits are in tool-exposure.ts; the hub's connector offers
 * the same three through the sealed line (apps/hub/src/mcp.ts).
 */
import { EXPOSURE_AREAS, EXPOSURE_LIMITS, exposureJobData, type ExposureDirectory } from "@kesher/shared";
import type { ToolExposure } from "./tool-exposure.js";
import type { ConnectorTool } from "./mcp-connector-tools.js";

const json = (data: unknown) => [{ type: "text" as const, text: JSON.stringify(data, null, 1) }];

/**
 * The directory `kesher_tools` answers (shared by the hub path).
 *
 * @param x - The exposure.
 * @param f - Optional `area`, `query` word and exact `name` (a name also returns that tool's schema).
 */
export function exposureDirectory(x: ToolExposure, f: { area?: string; query?: string; name?: string }): ExposureDirectory {
  const areas = x.areas();
  const tools = f.area || f.query || f.name ? x.list(f) : [];
  const off = f.area ? areas.find((a) => a.id === f.area) : undefined;
  return {
    areas,
    tools,
    ...(!f.area && !f.query && !f.name ? { note: "Pick an area (or a word, or a tool name for its schema) to list tools: kesher_tools with area, query or name." } : {}),
    ...(f.area && !off ? { note: `No such area. Areas: ${EXPOSURE_AREAS.map((a) => a.id).join(", ")}.` } : off && !off.on ? { note: `The "${off.id}" area is off (or the connector is off): the owner turns it on in KesherAI, Settings > Connector.` } : {}),
  };
}

/**
 * The three tools.
 *
 * @param x - The exposure (undefined: no tools).
 * @returns The tools in the shape routes/mcp-server.ts lists and calls.
 */
export function exposureMcpTools(x: ToolExposure | undefined): ConnectorTool[] {
  if (!x) return [];
  return [
    {
      name: "kesher_tools",
      description: "Finds KesherAI's tools for design, 3D modeling, sound and music, pictures, video, game engines (Unity, Unreal, Godot) and study. With no arguments it lists the areas and whether each is on; with area, query (a word) or name it lists tools, and a name also returns the tool's JSON schema. Then run one with kesher_call.",
      inputSchema: {
        type: "object",
        properties: {
          area: { type: "string", enum: EXPOSURE_AREAS.map((a) => a.id), description: "Only this area's tools." },
          query: { type: "string", maxLength: 60, description: "A word to look for in tool names and descriptions." },
          name: { type: "string", maxLength: 60, pattern: "^[a-z][a-z0-9_]*$", description: "One tool's exact name: returns its schema." },
        },
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true },
      run: async (a) => json(exposureDirectory(x, { ...(typeof a.area === "string" ? { area: a.area } : {}), ...(typeof a.query === "string" ? { query: a.query } : {}), ...(typeof a.name === "string" ? { name: a.name } : {}) })),
    },
    {
      name: "kesher_call",
      description: "Runs one KesherAI tool by name with JSON arguments (see kesher_tools for names and schemas). A quick tool answers at once; a long one (a model making a picture, a 3D model, a build) answers with a jobId: follow it with kesher_job. A tool that changes things waits for the owner's yes in KesherAI first (state awaiting_approval); never try to get around it. Models load by themselves at first use.",
      inputSchema: {
        type: "object",
        properties: {
          tool: { type: "string", maxLength: 60, pattern: "^[a-z][a-z0-9_]*$", description: "The tool's name (from kesher_tools)." },
          arguments: { type: "object", description: "The tool's arguments, as its schema says." },
          wait_seconds: { type: "integer", minimum: 0, maximum: EXPOSURE_LIMITS.waitSecondsMax, description: `How long to wait for a quick answer before getting a jobId (default ${EXPOSURE_LIMITS.waitMs / 1000}).` },
        },
        required: ["tool"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
      run: async (a) => {
        const waitMs = typeof a.wait_seconds === "number" ? Math.max(0, Math.min(a.wait_seconds, EXPOSURE_LIMITS.waitSecondsMax)) * 1000 : undefined;
        const r = await x.call(String(a.tool ?? ""), a.arguments ?? {}, waitMs === undefined ? {} : { waitMs });
        if (!r.ok) throw new Error(r.error);
        return json(exposureJobData(r.job));
      },
    },
    {
      name: "kesher_job",
      description: "Follows a KesherAI tool call that did not finish at once (jobId from kesher_call): running, awaiting_approval (the owner has not answered), done (with the text and assetIds), failed, denied. action cancel stops it.",
      inputSchema: {
        type: "object",
        properties: {
          jobId: { type: "string", pattern: "^[\\w-]{1,64}$", description: "The job's id (from kesher_call)." },
          action: { type: "string", enum: ["status", "cancel"], description: "status (default) or cancel." },
        },
        required: ["jobId"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: false, destructiveHint: false },
      run: async (a) => {
        const id = String(a.jobId ?? "");
        const j = a.action === "cancel" ? x.cancel(id) : x.job(id);
        if (!j) throw new Error("No such job (it may be older than an hour, or the PC restarted).");
        return json(exposureJobData(j));
      },
    },
  ];
}
