/**
 * The Unreal MCP version gate in Settings › Connections (GE-7): the view model shared by the MCP card
 * (McpSection.tsx) and the text tests. The core answers it from /api/unreal/mcp-gate (unreal-mcp.ts).
 */

export interface UnrealMcpGate {
  /** The engine version that has the engine's own MCP server. */
  min: string;
  /** Every installed engine with the gate's answer for it. */
  engines: Array<{ version: string; kind: string; mcp: boolean }>;
  /** The core's message (English). */
  messageEn: string;
  /** True when at least one engine is 5.8+. */
  anySupported: boolean;
}

/** The list of engine versions, or a note when none was found. */
const list = (versions: string[], none: string) => (versions.length ? versions.join(", ") : none);

/**
 * The card's text: which engines run Unreal's own MCP server, which older ones work through the bridge.
 *
 * @param g - The gate's answer.
 * @param he - The user's locale is Hebrew.
 */
export function unrealMcpGateText(g: UnrealMcpGate, he: boolean): { title: string; message: string } {
  if (he) {
    const newer = g.engines.filter((e) => e.mcp).map((e) => e.version);
    const older = g.engines.filter((e) => !e.mcp).map((e) => e.version);
    const title = "שרת MCP של Unreal";
    let message: string;
    if (newer.length > 0) {
      message =
        `Unreal ${g.min} ומעלה מריץ את שרת ה-MCP שלו (תוסף ModelContextProtocol): עם ${list(newer, "")} מותקן, ` +
        "שיחות יכולות להשתמש בכלי המנוע ישירות (רשימת ערכות כלים, תיאור, קריאה) כל עוד העורך פתוח.";
      if (older.length > 0) message += ` במנועים ישנים (${list(older, "")}) אין שרת מקורי; הכלים שלהם עובדים דרך תוסף הגשר של KesherAI.`;
    } else {
      const installed = g.engines.length ? ` (מותקן: ${list(g.engines.map((e) => e.version), "")})` : " (לא נמצאו מנועים)";
      message = `לא נמצא מנוע Unreal ${g.min} ומעלה${installed}: שרת ה-MCP המקורי דורש ${g.min} ומעלה. במנועים ישנים הכלים עובדים דרך תוסף הגשר של KesherAI.`;
    }
    return { title, message };
  }
  return { title: "Unreal MCP", message: g.messageEn };
}