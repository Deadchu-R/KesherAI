/**
 * One OpenAI-compatible address for the phone (Mika, an Android agent that drives apps from screenshots, or any other
 * OpenAI client): `/v1/chat/completions` and `/v1/models` already serve every model; this adds the gateway's own rules
 * for the virtual models `kesher-auto` and `kesher-vision`.
 *
 * Research (21.12): LiteLLM's proxy maps a virtual model name to a list of deployments with fallbacks and per-key rate
 * limits; OpenRouter's `openrouter/auto` picks one model per prompt; LM Studio's server is a thin local OpenAI-shaped
 * door with no auth. The lightest runtime is what KesherAI already has: the Fastify server, no extra process.
 *
 * Rules: off by default (Settings switch); the cheap model first; GhostCLI never sees sensitive words; a local GPU model
 * only when it is already loaded and no game runs (this gateway never loads one); a picture needs a vision model.
 */

/** The virtual models `/v1/models` lists while the gateway is on. */
export const GATEWAY_MODELS = [
  { id: "kesher-auto", about: "cheapest ready model; text or pictures" },
  { id: "kesher-vision", about: "a model that sees pictures (for screenshots)" },
] as const;

/** Whether `model` is one of the gateway's virtual models. */
export function isGatewayModel(model: unknown): model is (typeof GATEWAY_MODELS)[number]["id"] {
  return typeof model === "string" && GATEWAY_MODELS.some((m) => m.id === model);
}

/** Words that keep a request away from the flat-rate relay (GhostCLI): credentials, money, health, identity. */
const SENSITIVE = /password|passcode|passwd|secret|token|api[ _-]?key|private key|seed phrase|credit card|\bcvv\b|\biban\b|\bssn\b|bank|סיסמ|סיסמה|טוקן|מפתח פרטי|כרטיס אשראי|חשבון בנק|תעודת זהות|\bpin\b|otp|2fa/i;

/**
 * Whether the text holds a sensitive word.
 *
 * @param text - Every text of the request.
 * @returns True when GhostCLI must not get it.
 */
export function hasSensitiveWords(text: string): boolean {
  return SENSITIVE.test(text);
}

/** A model the gateway may pick from. */
export interface GatewayCandidate {
  id: string;
  providerId: string;
  where: "local" | "server" | "cloud";
  vision: boolean;
  /** Local only: loaded now. */
  loaded?: boolean;
}

/** What the gateway knows about the PC now. */
export interface GatewayEnv {
  gameRunning: boolean;
}

/**
 * The model for one request: ready ones only, vision when a picture is in it, no GhostCLI when a word is sensitive, no
 * local model while a game runs or when it is not loaded, then the order server, cloud, local-loaded (cheap first).
 *
 * @param models - The chat models the registry lists.
 * @param p - What the request holds.
 * @param p.vision - A picture is in it, or the virtual model is `kesher-vision`.
 * @param p.sensitive - {@link hasSensitiveWords} of the request.
 * @param env - The PC's state.
 * @returns The model id, or undefined when nothing fits.
 */
export function pickGatewayModel(models: readonly GatewayCandidate[], p: { vision: boolean; sensitive: boolean }, env: GatewayEnv): string | undefined {
  const rank = { server: 0, cloud: 1, local: 2 } as const;
  return models
    .filter((m) => (!p.vision || m.vision) && !(p.sensitive && m.providerId === "ghostcli") && !(m.where === "local" && (env.gameRunning || !m.loaded)))
    .sort((a, b) => rank[a.where] - rank[b.where])[0]?.id;
}

/** A sliding one-minute limit per key (a device token), in memory. */
export class RateLimit {
  private readonly hits = new Map<string, number[]>();

  /** @param perMinute - Requests a key may make in one minute. */
  constructor(private readonly perMinute: () => number) {}

  /**
   * Counts one request.
   *
   * @param key - Who asks.
   * @param now - Time in ms (tests set it).
   * @returns False when the key is over its limit.
   */
  allow(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= this.perMinute()) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 500) for (const [k, v] of this.hits) if (!v.some((t) => now - t < 60_000)) this.hits.delete(k);
    return true;
  }
}
