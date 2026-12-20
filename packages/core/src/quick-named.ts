/**
 * Quick answers from one provider by name (`/v1/ask` and the connector's ask with `prefer: "<provider>"`; Roee 14.12:
 * every provider answers quick asks, as Codex does for the Bootkeh simulations). The same rules for each: low
 * reasoning (medium only when the caller asks for thinking), a daily cap of its own, its own line (two at a time, in
 * quick-ask.ts), never in its task work's way, and stopped while it is signed out or its limit is reached.
 *
 * - Models in KesherAI's registry (GhostCLI, Gemini, OpenCode Go, NVIDIA NIM, the free cloud pool and each free
 *   service, the local llama.cpp model): one model turn, thinking off unless asked.
 * - Codex: one read-only `codex exec` (the inbox's Codex rules, its own cap `taskInbox.codex.askCap`).
 * - Claude Code: one `claude -p` turn with no tools in an empty folder (Haiku unless the caller names a model).
 * - Antigravity cannot: it runs only inside its own editor, with no way to answer a question without it.
 *
 * @packageDocumentation
 */
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import type { ModelTurn } from "@kesher/agent";
import { pickQuickModel, type NamedRunner } from "./quick-ask.js";
import type { CodexRunEnd } from "./codex-exec.js";

/** Other names a caller may use for a provider. */
export const QUICK_ALIASES: Readonly<Record<string, string>> = { opencode: "opencode-go", nvidia: "nvidia-nim", free: "freecloud", "claude-code": "claude", gemini_code: "gemini" };

/** Providers that cannot answer a quick ask, and why (in words for the caller). */
export const QUICK_CANNOT: Readonly<Record<string, string>> = {
  antigravity: "Antigravity cannot answer quick asks: it runs only inside its own editor, with no way to answer a question without it (use gemini for the same models' family, or another provider).",
};

/** The inbox's executors whose usage limit holds back each provider's quick asks. */
const LIMIT_KEYS: Readonly<Record<string, readonly string[]>> = { "opencode-go": ["opencode"], gemini: ["gemini", "gemini-code"], ghostcli: ["ghostcli"], claude: ["claude"] };

/**
 * The inbox executors whose usage limit holds back a provider's quick asks.
 *
 * @param provider - The provider id (the part of a model id before the slash).
 * @returns The executor names (none for a provider with no limit memory).
 */
export function limitKeysOf(provider: string): readonly string[] {
  return LIMIT_KEYS[provider] ?? [];
}

/** What {@link namedQuick} needs from the server. */
export interface NamedQuickDeps {
  /** The registry's chat models (ids `<provider>/<model>`). */
  chatModels: () => Promise<string[]>;
  /** One model turn (thinking off for "low"; a little for "medium"). */
  turn: (id: string, effort: "low" | "medium") => ModelTurn;
  /** The inbox's Codex rules for a quick answer (inbox-runner.ts `codexQuick`). */
  codex?: (used: number) => Promise<{ ask: (o: { prompt: string; model: string; effort: "low" | "medium" | "high"; signal: AbortSignal }) => Promise<CodexRunEnd>; model: string; effort?: "low" | "medium" | "high" } | { error: string }>;
  /** Claude Code: one answer to the whole question with this model in an empty folder, or undefined when it is not installed. */
  claude?: (o: { model: string; prompt: string; cwd: string; signal: AbortSignal }) => Promise<{ ok: true; text: string } | { ok: false; error: string }> | undefined;
  /** Where empty folders for Claude Code's asks are made (removed after each). */
  scratch: string;
  /** Until when a provider's usage limit holds it (the inbox's limits, by executor). */
  limitUntil: (executor: string) => number | undefined;
  /** Today's quick-answer cap of a provider (0: none). */
  cap: (provider: string) => number;
  /** The clock. */
  now?: () => number;
}

/** The whole question in one text, for a program that takes one message (Codex, Claude Code). */
function oneText(a: { system?: string; schemaLine: string; prompt: string }): string {
  return [a.system ?? "", a.schemaLine, a.prompt, "Answer directly; do not run commands or read files."].filter(Boolean).join("\n\n");
}

/**
 * The `named` dependency of quick-ask.ts: a provider's runner for one ask, or why it may not answer now.
 *
 * @param d - The server's parts.
 * @returns The function QuickAsk calls with the provider's name, the caller's model and today's count.
 */
export function namedQuick(d: NamedQuickDeps): (provider: string, o: { model?: string; used: number }) => Promise<NamedRunner | { error: string }> {
  const now = d.now ?? Date.now;
  return async (asked, o) => {
    const provider = QUICK_ALIASES[asked] ?? asked;
    if (QUICK_CANNOT[provider]) return { error: QUICK_CANNOT[provider]! };
    // The local engines go through prefer "local", which keeps the game and allowed-hours rules.
    if (/^(llamacpp|ollama|lmstudio|sdcpp|quickask)/.test(provider)) return { error: `${provider} is a local engine: use prefer "local" (it never runs during a game, and a large model only in the allowed hours).` };
    if (provider === "codex") {
      if (!d.codex) return { error: "Codex is not available in this KesherAI." };
      // The inbox applies Codex's own cap (taskInbox.codex.askCap), sign-in and limit.
      const may = await d.codex(o.used);
      if ("error" in may) return may;
      return {
        model: `codex/${o.model ?? (may.model || "default")}`,
        run: async (a) => {
          // The setting's level (low by default); an ask with think gets medium at least.
          const set = may.effort ?? "low";
          const r = await may.ask({ prompt: oneText(a), model: o.model ?? may.model, effort: a.effort === "medium" && set === "low" ? "medium" : set, signal: a.signal });
          if (r.ok && r.text.trim()) return { ok: true, text: r.text.trim() };
          return { ok: false, error: r.limit ? "Codex's usage limit was reached." : r.auth ? "Codex needs a new sign-in (codex login)." : (r.error ?? r.stderr ?? "Codex did not answer").slice(0, 200) };
        },
      };
    }
    const cap = d.cap(provider);
    if (o.used >= cap) return { error: cap ? `Today's limit of ${cap} quick answers from ${provider} is reached (Settings › Connector › Quick answers).` : `Quick answers from ${provider} are off (cap 0).` };
    const until = Math.max(0, ...(LIMIT_KEYS[provider] ?? []).map((k) => d.limitUntil(k) ?? 0));
    if (until > now()) return { error: `${provider}'s usage limit was reached; it can answer again at ${new Date(until).toISOString()}.` };
    if (provider === "claude") {
      const model = o.model ?? "haiku";
      if (!/^[\w.:[\]-]{1,80}$/.test(model)) return { error: "The Claude model name has odd characters." };
      return {
        model: `claude/${model}`,
        run: async (a) => {
          const cwd = join(d.scratch, `ask-${process.pid}-${now()}-${Math.random().toString(36).slice(2, 8)}`);
          await mkdir(cwd, { recursive: true });
          try {
            const r = d.claude?.({ model, prompt: oneText(a), cwd, signal: a.signal });
            return r ? await r : { ok: false, error: "Claude Code is not installed on this PC." };
          } finally {
            await rm(cwd, { recursive: true, force: true }).catch(() => undefined);
          }
        },
      };
    }
    const pick = pickQuickModel(provider, await d.chatModels(), o.model);
    if ("error" in pick) return pick;
    return {
      model: pick.id,
      run: async (a) => {
        const system = [a.system ?? "", a.schemaLine].filter(Boolean).join("\n\n");
        const messages = [...(system ? [{ role: "system" as const, content: system }] : []), { role: "user" as const, content: a.prompt }];
        try {
          const r = await d.turn(pick.id, a.effort)({ messages, tools: [], maxTokens: a.maxTokens + (a.effort === "medium" ? 1024 : 0), ...(a.temperature !== undefined ? { temperature: a.temperature } : {}) }, a.signal, () => undefined);
          return { ok: true, text: r.text };
        } catch (e) {
          return { ok: false, error: `${pick.id}: ${((e as Error).message || "error").slice(0, 200)}` };
        }
      },
    };
  };
}
