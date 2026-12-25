/**
 * The providers the hub may forward to: fixed base URLs and endpoints only, so it can never be used as an open proxy.
 */

/**
 * Whether the provider allows a middleman to hold the key. `unverified`: its terms were not confirmed, so a key is
 * saved only when the owner says they checked. `no`: never.
 */
export type Middleman = "no" | "unverified";

/** One provider the hub knows. */
export interface HubProvider {
  id: string;
  name: string;
  middleman: Middleman;
  /** Fixed: nothing from a request changes the host or the path. */
  baseUrl: string;
  /** The one endpoint it forwards. */
  path: "chat/completions" | "messages";
  auth: "bearer" | "x-api-key";
}

const openAiStyle = (id: string, name: string, baseUrl: string, middleman: Middleman = "unverified"): HubProvider => ({ id, name, middleman, baseUrl, path: "chat/completions", auth: "bearer" });

/** API-key providers only. Subscription sign-ins (Claude, Codex, Gemini) are not here and their tokens are refused. */
export const HUB_PROVIDERS: readonly HubProvider[] = [
  openAiStyle("openai", "OpenAI", "https://api.openai.com/v1"),
  { id: "anthropic", name: "Anthropic", middleman: "unverified", baseUrl: "https://api.anthropic.com/v1", path: "messages", auth: "x-api-key" },
  openAiStyle("gemini", "Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai"),
  openAiStyle("groq", "Groq", "https://api.groq.com/openai/v1"),
  openAiStyle("mistral", "Mistral", "https://api.mistral.ai/v1"),
  openAiStyle("deepseek", "DeepSeek", "https://api.deepseek.com/v1"),
  openAiStyle("openrouter", "OpenRouter", "https://openrouter.ai/api/v1"),
  openAiStyle("ghostcli", "GhostCLI", "https://ghostcli.cloud/v1", "no"),
];
