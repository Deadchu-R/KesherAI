/**
 * Copilot-style suggestions in the code editor: the model gets the code
 * around the cursor and answers with what comes next (a line or a short
 * block), shown greyed out; Tab inserts it. Any chat model works; a small
 * fast coder model (e.g. Qwen2.5-Coder 1.5B–7B) keeps it quick.
 */
import type { ProviderRegistry } from "@kesher/providers";

/**
 * The model that may read the file's text for the code-editor routes. The editor may name a model, but only a model
 * that stays on this computer or the owner's own computers (not a cloud one) is taken from the caller; anything else
 * (unknown id, cloud model, an id that is not a plain string) falls back to the model chosen in Settings. The chosen
 * model itself is always allowed, even a cloud one: that was the owner's own choice.
 *
 * @param registry - The provider registry, to find where a requested model runs.
 * @param requested - The `model` field sent by the caller (untrusted).
 * @param configured - `activeModels.codeInline` from Settings (may be empty = off).
 * @returns The model id to use, or `""` when none is allowed.
 */
export function pickCodeModel(registry: Pick<ProviderRegistry, "resolve">, requested: unknown, configured: string | undefined): string {
  const fallback = configured ?? "";
  if (typeof requested !== "string" || !requested || requested.length > 200 || requested === fallback) return fallback;
  try {
    return registry.resolve(requested).provider.location === "cloud" ? fallback : requested;
  } catch {
    return fallback;
  }
}

/**
 * A counter that lets at most `max` calls run at once (one per editor route is plenty: a newer keystroke aborts the
 * older call). `enter()` answers false when full; call the returned `leave` exactly once when the call ends.
 *
 * @param max - How many calls may run at the same time.
 * @returns `enter` (returns the `leave` function, or undefined when full).
 */
export function concurrencyGate(max: number): { enter(): (() => void) | undefined } {
  let running = 0;
  return {
    enter() {
      if (running >= max) return undefined;
      running++;
      let left = false;
      return () => {
        if (!left) {
          left = true;
          running--;
        }
      };
    },
  };
}

/** What the model is asked: the code before and after the cursor, the answer is only the missing part. */
export function inlinePrompt(o: { language: string; path: string; prefix: string; suffix: string }): string {
  return [
    `Complete the code at <CURSOR> in ${o.path || "this file"} (${o.language}).`,
    "Answer with ONLY the text to insert at <CURSOR>: no explanations, no code fences, no repeating the code before it. Usually the rest of the line, or a few lines when a block clearly starts. Answer with nothing if nothing fits.",
    "",
    `${o.prefix}<CURSOR>${o.suffix}`,
  ].join("\n");
}

/** The model's answer made safe to insert: fences, thinking and repeated text before the cursor removed, at most 12 lines. */
export function cleanInline(answer: string, prefix: string, suffix: string): string {
  let t = answer.replace(/<think>[\s\S]*?<\/think>/g, "");
  const fence = /```[\w+#-]*[^\S\n]*\n([\s\S]*?)(?:```|$)/.exec(t);
  if (fence) t = fence[1]!;
  t = t.replace(/<CURSOR>/g, "").replace(/^\n+/, "").replace(/\s+$/, "");
  // A model that writes the current line again from its start: keep only what follows the cursor.
  const line = prefix.slice(prefix.lastIndexOf("\n") + 1);
  if (line.trim() && t.startsWith(line.trimStart())) t = t.slice(line.trimStart().length);
  else if (line.trim() && t.startsWith(line)) t = t.slice(line.length);
  // Nothing that only repeats what is already after the cursor.
  const next = suffix.trimStart().split("\n")[0]!.trim();
  if (next && t.trim() === next) return "";
  return t.split("\n").slice(0, 12).join("\n");
}
