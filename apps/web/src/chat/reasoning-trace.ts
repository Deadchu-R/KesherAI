type TracePart = { kind: "answer" | "reasoning"; text: string };

/**
 * Splits a reply into answer text and tagged reasoning, including an unfinished reasoning block.
 * @param text - The assistant reply, with any inline `<think>` markers.
 */
export function reasoningParts(text: string): TracePart[] {
  const parts: TracePart[] = [];
  const markers = /```[\s\S]*?(?:```|$)|`[^`\n]*`|<\/?think>/gi;
  let kind: TracePart["kind"] = "answer";
  let start = 0;
  for (const match of text.matchAll(markers)) {
    const marker = match[0].toLowerCase();
    if (marker !== (kind === "answer" ? "<think>" : "</think>")) continue;
    if (match.index > start) parts.push({ kind, text: text.slice(start, match.index) });
    kind = kind === "answer" ? "reasoning" : "answer";
    start = match.index + marker.length;
  }
  if (start < text.length) parts.push({ kind, text: text.slice(start) });
  return parts;
}
