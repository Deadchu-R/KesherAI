/**
 * The Blueprint a chat is connected to (BlueprintChatPanel.tsx): kept apart from the panel so the chat page can read
 * and send it without loading the panel and its graph canvas, which load only when the panel opens.
 */

/** The Blueprint connected to a chat (remembered per chat on this device). */
export function chatBlueprint(convId: string): string {
  try {
    return localStorage.getItem(`kesher.chat.bp.${convId}`) ?? "";
  } catch {
    return "";
  }
}

/** The line added to each message while a Blueprint is connected, so the agent knows what "it" is. */
export function blueprintContext(path: string): string {
  return path ? `\n\n[Connected Unreal Blueprint: ${path}. Use unreal_read_graph, unreal_change_graph and unreal_test_blueprint on it.]` : "";
}
