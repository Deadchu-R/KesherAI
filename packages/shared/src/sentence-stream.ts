/**
 * Sentence-by-sentence translation of a streamed answer (the gate's translator, Roee 29.11): the big model writes in
 * English, and each finished sentence is translated into Hebrew while the rest is still being written, so the wait
 * stays short. Code blocks (``` fences) and inline code are never cut and never translated.
 *
 * Shared by the agent (it feeds the model's deltas in) and the server (tests, the gate's wiring).
 */

/** One piece of the answer: a sentence (or a code block) and the spaces/newlines after it. */
export interface SentenceChunk {
  /** The text itself, without the whitespace after it. */
  text: string;
  /** The whitespace that followed it (kept as it was, so line breaks and lists survive). */
  gap: string;
  /** A fenced code block (or only whitespace): passed through untouched. */
  keep: boolean;
}

/** Hebrew letters (the gate translates only when the user wrote Hebrew). */
const HEBREW = /[֐-׿]/;

/**
 * Whether a text has Hebrew letters.
 *
 * @param text - The text.
 * @returns True when at least one Hebrew letter is in it.
 */
export function hasHebrew(text: string): boolean {
  return HEBREW.test(text);
}

/** Ends of a sentence: . ! ? … and the Hebrew sof pasuq, with any closing quotes or brackets after them. */
const END = /[.!?…׃]["'”’)\]]*$/;

/**
 * Splits a streamed text into sentences as it arrives. A sentence ends at an end mark followed by whitespace, or at a
 * line break; a ``` fence is held until it closes and comes out whole (marked `keep`); inline `code` is never cut.
 */
export class SentenceSplitter {
  private buf = "";

  /**
   * Adds a piece of the stream.
   *
   * @param delta - The new text.
   * @returns The sentences that are complete now (possibly none).
   */
  push(delta: string): SentenceChunk[] {
    this.buf += delta;
    return this.take(false);
  }

  /**
   * Ends the stream.
   *
   * @returns Whatever was left (an unfinished sentence, or an unclosed code block as it is).
   */
  flush(): SentenceChunk[] {
    return this.take(true);
  }

  /** Cuts complete chunks off the front of the buffer. */
  private take(end: boolean): SentenceChunk[] {
    const out: SentenceChunk[] = [];
    for (;;) {
      const cut = this.nextCut(end);
      if (!cut) break;
      const piece = this.buf.slice(0, cut.at);
      this.buf = this.buf.slice(cut.at);
      const m = /\s*$/.exec(piece)!;
      const text = piece.slice(0, m.index);
      out.push({ text, gap: m[0], keep: cut.keep || !text.trim() });
    }
    return out;
  }

  /** Where the next complete chunk ends (including the whitespace after it), or undefined when none is complete yet. */
  private nextCut(end: boolean): { at: number; keep: boolean } | undefined {
    const b = this.buf;
    if (!b) return undefined;
    // A code block at the start: held until its closing fence (and the line break after it) has arrived.
    const lead = /^\s*/.exec(b)![0].length;
    if (b.startsWith("```", lead)) {
      const close = b.indexOf("```", lead + 3);
      if (close < 0) return end ? { at: b.length, keep: true } : undefined;
      const lineEnd = b.indexOf("\n", close + 3);
      if (lineEnd < 0) return end ? { at: b.length, keep: true } : undefined;
      return { at: this.withGap(lineEnd), keep: true };
    }
    let inCode = false;
    for (let i = lead; i < b.length; i++) {
      const c = b[i]!;
      if (c === "`") {
        // A fence in the middle of the text: the text before it is a chunk of its own.
        if (b.startsWith("```", i)) return i > lead ? { at: i, keep: false } : undefined;
        inCode = !inCode;
        continue;
      }
      if (inCode) continue;
      if (c === "\n") return { at: this.withGap(i), keep: false };
      if (/\s/.test(c) && END.test(b.slice(lead, i))) {
        // The whitespace after the mark may still be growing (a "\n" can follow): wait unless more text follows it.
        const at = this.withGap(i);
        if (at < b.length || end) return { at, keep: false };
        return undefined;
      }
    }
    return end ? { at: b.length, keep: false } : undefined;
  }

  /** The index just after the whitespace that starts at `i`. */
  private withGap(i: number): number {
    let j = i;
    while (j < this.buf.length && /\s/.test(this.buf[j]!)) j++;
    return j;
  }
}

/**
 * Translates a stream sentence by sentence, one at a time in order (so they come out in order), while the stream goes
 * on. Code blocks and whitespace pass through. When one translation fails, the rest are not asked for and
 * {@link LiveTranslation.finish} rejects (the caller keeps the original).
 */
export class LiveTranslation {
  private readonly splitter = new SentenceSplitter();
  private chain: Promise<void> = Promise.resolve();
  private readonly parts: string[] = [];
  private failed?: Error;

  /**
   * @param translate - Translates one sentence.
   * @param onPart - Gets each translated piece (with its whitespace) as soon as it is ready.
   * @param signal - Stops asking for more.
   */
  constructor(
    private readonly translate: (sentence: string, signal: AbortSignal) => Promise<string>,
    private readonly onPart: (text: string) => void,
    private readonly signal: AbortSignal,
  ) {}

  /** @param delta - The next piece of the original stream. */
  push(delta: string): void {
    for (const c of this.splitter.push(delta)) this.queue(c);
  }

  /**
   * Waits for the last translations.
   *
   * @returns The whole translated text.
   */
  async finish(): Promise<string> {
    for (const c of this.splitter.flush()) this.queue(c);
    await this.chain;
    if (this.failed) throw this.failed;
    return this.parts.join("").trim();
  }

  private queue(c: SentenceChunk): void {
    this.chain = this.chain.then(async () => {
      if (this.failed) return;
      try {
        this.signal.throwIfAborted();
        const text = c.keep ? c.text : (await this.translate(c.text, this.signal)).trim() || c.text;
        const part = `${text}${c.gap}`;
        this.parts.push(part);
        this.onPart(part);
      } catch (e) {
        this.failed = e instanceof Error ? e : new Error(String(e));
      }
    });
  }
}
