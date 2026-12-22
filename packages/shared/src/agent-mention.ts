/** `@agent` mentions in a chat message (WORK_LIST 15 W5): who is named, and the rest of the text as the task. */

/** An agent that can be named after `@`. */
export interface MentionMember {
  id: string;
  /** The names it answers to, without the `@` (Latin or Hebrew). */
  aliases: readonly string[];
}

/** One mention found in a message. */
export interface AgentMention {
  /** The member's id. */
  agent: string;
  /** The message without that mention. */
  task: string;
}

/** Direction marks a Hebrew keyboard or a paste leaves inside text. */
const DIRECTION_MARKS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Code blocks, inline code, quoted lines and quoted words: an `@name` in them is talked about, not called. */
const NOT_SPOKEN = [/```[\s\S]*?(?:```|$)/g, /`[^`\n]*`/g, /^[ \t]*>.*$/gm, /(?<![\p{L}\p{N}])(?:"[^"\n]*"|“[^”\n]*”|„[^“”\n]*[“”])/gu];

/**
 * Finds the first mention of a known agent. E-mail addresses, code, quotes and unknown names are not mentions.
 *
 * @param text - The message.
 * @param members - Who can be named.
 * @returns The agent and the rest of the text as its task, or undefined.
 */
export function parseAgentMentions(text: string, members: readonly MentionMember[]): AgentMention | undefined {
  const clean = text.replace(DIRECTION_MARKS, "");
  const spoken = NOT_SPOKEN.reduce((s, re) => s.replace(re, (m) => " ".repeat(m.length)), clean);
  const byAlias = new Map(members.flatMap((m) => m.aliases.map((a) => [a.toLowerCase(), m.id] as const)));
  for (const found of spoken.matchAll(/(?<![\p{L}\p{N}_.+@/-])@([\p{L}\p{N}_'׳-]+)/gu)) {
    // A closing apostrophe or a trailing hyphen is punctuation, not part of the name.
    const name = found[1]!.replace(/['-]+$/, "");
    const agent = byAlias.get(name.toLowerCase());
    if (!agent) continue;
    const before = clean.slice(0, found.index).replace(/[ \t]+$/, "");
    const after = clean.slice(found.index + 1 + name.length).replace(/^[ \t]*[,:]?[ \t]*/, "");
    const gap = before && after && !before.endsWith("\n") && !after.startsWith("\n") ? " " : "";
    return { agent, task: `${before}${gap}${after}`.trim() };
  }
  return undefined;
}
