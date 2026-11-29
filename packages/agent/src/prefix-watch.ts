/**
 * Watches the stable start of a chat's requests (the system turn, then the tool list) between turns. A local engine
 * (llama.cpp) reuses its prompt cache only while the start of the request stays byte-identical, so when one of these
 * blocks changes between two turns of the same chat, every token after it is read again. The watcher names the block
 * that changed, once per chat, so the log says what broke the cache.
 */
import { createHash } from "node:crypto";

/** The blocks of the stable prefix, in the order they are sent: name -> text. */
export type PrefixBlocks = Readonly<Record<string, string>>;

/** A short fingerprint of a block (the text itself is not kept: it can be long and private). */
const fingerprint = (text: string): string => createHash("sha1").update(text).digest("hex");

/** Remembers the last turn's prefix blocks of one chat and reports the first change. */
export class PrefixWatch {
  private last: Map<string, string> | null = null;
  private warned = false;

  /**
   * Compares this turn's blocks with the last turn's.
   *
   * @param blocks - This turn's prefix blocks, in the order they are sent.
   * @returns The names of the blocks that changed, only the first time a change is seen in this chat (later
   *   changes return an empty list, so the log is warned once); empty on the first turn or when nothing changed.
   */
  check(blocks: PrefixBlocks): string[] {
    const now = new Map(Object.entries(blocks).map(([name, text]) => [name, fingerprint(text)]));
    const before = this.last;
    this.last = now;
    if (!before || this.warned) return [];
    const changed = [...now.keys()].filter((name) => before.get(name) !== now.get(name));
    if (changed.length) this.warned = true;
    return changed;
  }
}

/**
 * The size of the stable prefix in tokens (estimated from its characters).
 *
 * @param blocks - The prefix blocks.
 * @param charsPerToken - This model's characters per token.
 * @returns The estimated token count, rounded.
 */
export function prefixTokens(blocks: PrefixBlocks, charsPerToken: number): number {
  const chars = Object.values(blocks).reduce((a, t) => a + t.length, 0);
  return Math.round(chars / Math.max(1, charsPerToken));
}
