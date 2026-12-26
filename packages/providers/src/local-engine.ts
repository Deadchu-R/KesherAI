import type { ChatStreamEvent } from "@kesher/shared";
import { OpenAICompatibleProvider } from "./openai-compatible.js";
import type { ProviderConfig, ProviderChatRequest, ProviderFactory, ProviderToolChatRequest, ProviderToolChatResult } from "./provider.js";

/**
 * The external local engine: a server the user runs themselves (llama.cpp, Ollama, Basalt, any OpenAI-compatible
 * server) on this computer or on another one in the home network. KesherAI never starts it, only connects, checks
 * that it answers, lists its models and talks to it. Its models count as local (nothing leaves the user's network).
 */

/** The provider type of a connected external engine. */
export const LOCAL_ENGINE_TYPE = "local-engine";

/** Why an engine address was refused or did not answer (codes, so the interface can show Hebrew or English text). */
export type EngineProblem = "bad-url" | "not-local" | "unreachable" | "unauthorized" | "not-openai" | "no-models";

/** A checked engine address. `loopback` is true when the engine runs on this very computer. */
export type EngineUrl = { ok: true; url: string; loopback: boolean } | { ok: false; why: "bad-url" | "not-local" };

/** @returns The IPv4 octets of a dotted address, or undefined when it is not one. */
function octets(host: string): number[] | undefined {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return undefined;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : undefined;
}

/**
 * Checks the address of an external engine and returns it in its saved form (`http(s)://host:port/v1`, no trailing
 * slash). Only the user's own machines are accepted: loopback (`localhost`, `127.x`, `::1`) or a home-network IPv4
 * literal (10.x, 172.16-31.x, 192.168.x, 169.254.x). Names (other than `localhost`), public addresses, wildcard
 * `0.0.0.0`, IPv4-mapped IPv6, and addresses with a login, query or fragment are refused, the same strictness as
 * `assertSafeBind` for the cluster gate, so a pasted cloud address can never be labelled "local".
 *
 * @param input - What the user typed (a missing `/v1` is added, a missing scheme is `http://`).
 */
export function parseEngineUrl(input: string): EngineUrl {
  const raw = input.trim();
  if (!raw || raw.length > 300) return { ok: false, why: "bad-url" };
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`);
  } catch {
    return { ok: false, why: "bad-url" };
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.search || u.hash) return { ok: false, why: "bad-url" };
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  const o = octets(host);
  const loopback = host === "localhost" || host === "::1" || o?.[0] === 127;
  const lan = !!o && o.join(".") !== "0.0.0.0" && (o[0] === 10 || (o[0] === 172 && (o[1] ?? 0) >= 16 && (o[1] ?? 0) <= 31) || (o[0] === 192 && o[1] === 168) || (o[0] === 169 && o[1] === 254));
  if (!loopback && !lan) return { ok: false, why: "not-local" };
  const path = u.pathname.replace(/\/+$/, "");
  const base = `${u.protocol}//${u.host}${path.endsWith("/v1") ? path : `${path}/v1`}`;
  return { ok: true, url: base, loopback };
}

/** A URL-safe provider id for an engine address, like `engine-127-0-0-1-8080`. */
export function engineId(url: string): string {
  const p = parseEngineUrl(url);
  const host = p.ok ? new URL(p.url).host : "engine";
  return `engine-${host.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`.slice(0, 60);
}

/** The result of asking an engine whether it is up. */
export interface EngineProbe {
  ok: boolean;
  /** Why not (when `ok` is false). */
  why?: EngineProblem;
  /** Model ids the engine lists (at most 200). */
  models: string[];
  /** How long the answer took, in milliseconds. */
  ms: number;
}

/**
 * Asks an engine for its model list (the health check and the list in one request). Never throws. Sends no body
 * and never logs the key.
 *
 * @param url - A checked address ({@link parseEngineUrl}).
 * @param apiKey - The engine's key, when it wants one.
 * @param doFetch - The fetch to use (tests pass a fake).
 * @param timeoutMs - How long to wait.
 */
export async function probeEngine(url: string, apiKey?: string, doFetch: typeof fetch = fetch, timeoutMs = 4000): Promise<EngineProbe> {
  const started = Date.now();
  const done = (p: Omit<EngineProbe, "ms">): EngineProbe => ({ ...p, ms: Date.now() - started });
  const checked = parseEngineUrl(url);
  if (!checked.ok) return done({ ok: false, why: checked.why, models: [] });
  try {
    const res = await doFetch(`${checked.url}/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(timeoutMs),
      redirect: "error",
    });
    if (res.status === 401 || res.status === 403) return done({ ok: false, why: "unauthorized", models: [] });
    if (!res.ok) return done({ ok: false, why: "not-openai", models: [] });
    const json = (await res.json().catch(() => undefined)) as { data?: unknown } | undefined;
    if (!json || !Array.isArray(json.data)) return done({ ok: false, why: "not-openai", models: [] });
    const models = json.data.map((m) => (m && typeof m === "object" ? (m as { id?: unknown }).id : undefined)).filter((id): id is string => typeof id === "string" && id.length > 0).slice(0, 200);
    return models.length ? done({ ok: true, models }) : done({ ok: false, why: "no-models", models });
  } catch {
    return done({ ok: false, why: "unreachable", models: [] });
  }
}

let gate: () => boolean = () => false;

/**
 * Sets the "a game is running" check (the server passes the shared game signal). While it is true, an engine on this
 * same computer gets no new request, so it cannot load a model onto the card the game uses. An engine on another
 * computer is not affected.
 */
export function setLocalEngineGate(blocked: () => boolean): void {
  gate = blocked;
}

/** An OpenAI-compatible server the user runs; see the file comment. Counts as `local`, refuses unsafe addresses. */
export class LocalEngineProvider extends OpenAICompatibleProvider {
  private readonly onThisPc: boolean;

  /** @throws Error when the address is not on the user's own machines ({@link parseEngineUrl}). */
  constructor(config: ProviderConfig) {
    const checked = parseEngineUrl(config.baseUrl ?? "");
    if (!checked.ok) throw new Error(`Provider "${config.id}": the engine address must be this computer or a home-network address`);
    super({ ...config, baseUrl: checked.url, location: "local" });
    this.onThisPc = checked.loopback;
  }

  private refuseDuringGame(): void {
    if (this.onThisPc && gate()) throw new Error("A game is running on this computer, so the local engine gets no new request now.");
  }

  /** Undefined while this computer's engine gets no new request, so that no call is made for it outside this provider. */
  override localEndpoint(): ReturnType<OpenAICompatibleProvider["localEndpoint"]> {
    return this.onThisPc && gate() ? undefined : super.localEndpoint();
  }

  /** @inheritDoc */
  override async *chat(request: ProviderChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    this.refuseDuringGame();
    yield* super.chat(request, signal);
  }

  /** @inheritDoc */
  override async chatWithTools(request: ProviderToolChatRequest, signal?: AbortSignal, onText?: (delta: string) => void): Promise<ProviderToolChatResult> {
    this.refuseDuringGame();
    return super.chatWithTools(request, signal, onText);
  }
}

/** Builds {@link LocalEngineProvider}. */
export const localEngineFactory: ProviderFactory = {
  type: LOCAL_ENGINE_TYPE,
  displayName: "External local engine (llama.cpp, Ollama, Basalt...)",
  categories: ["chat", "embedding"],
  create: (config) => new LocalEngineProvider(config),
};
