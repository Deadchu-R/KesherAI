/**
 * How a research's name is shown (Roee, 3.12: the number goes at the start of the name, always). The Gemini chat keeps its
 * own title "KesherAI#84 topic" (the reader finds the chat by it); every list in the app shows "#84 topic".
 */

/** @returns The title with its number first ("KesherAI#84 topic" becomes "#84 topic"); other titles are unchanged. */
export function shownResearchTitle(title: string): string {
  return title.replace(/^KesherAI(?=#\d)/, "");
}

/** The `ref` of a prompt made for a task of the inbox ("inbox:<id>"; gemini-reader `inboxRef`). */
export const INBOX_REF = /^inbox:/;
