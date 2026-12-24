/**
 * A chat's turn run by kesherd with a local model (design D5 stage D, docs/KESHERD.md "Chat turns"): kesherd asks the
 * engine and decides what happens next; the session keeps the chat and runs every tool itself (agent
 * delegated-turn.ts). Only behind `kesherd.enabled`, only for a model server on this computer (llama.cpp, LM Studio,
 * Ollama and the like). Anything it cannot use is undefined, and the session runs the turn itself.
 */
import type { DelegatedItem, DelegatedLink, TurnDelegate } from "@kesher/agent";
import { OpenAICompatibleProvider, type ProviderRegistry, type ProviderToolChatRequest } from "@kesher/providers";
import type { RerouteReason, ThinkingLevel } from "@kesher/shared";
import { isLoopbackUrl, pickKesherd, type KesherdLink, type KesherdTarget } from "./kesherd-probe.js";
import { noteWritingSpeed, toolRequestFor } from "./model-turn.js";
import type { PersonaParams } from "./personas.js";
import { isOutOfMemory, watchFirstWord, type SlowWatch } from "./reroute-offer.js";

/** What a turn in kesherd needs. */
export interface KesherdTurnOptions {
  enabled: boolean;
  target: KesherdTarget;
  link?: KesherdLink;
  registry: ProviderRegistry;
  modelId: string;
  params?: PersonaParams;
  /** The chat's thinking level. */
  thinking?: () => ThinkingLevel | undefined;
  /** Offers the free cloud for a model that is silent or out of memory, as the app's own turn (reroute-offer.ts). */
  offer?: (reason: RerouteReason) => void;
  /** How long "silent" is (tests). */
  slowMs?: number;
  fetch?: typeof fetch;
}

/** Each wait for the turn's next items, inside the request's limit. */
const WAIT_SECONDS = 4;
const TIMEOUT_MS = 15_000;

/** One POST to kesherd; its JSON, or undefined. */
async function post(o: KesherdTurnOptions, path: string, body: unknown, stop?: AbortSignal): Promise<Record<string, unknown> | undefined> {
  try {
    const { target } = await pickKesherd(o.target, o.link);
    if (!target.token || !isLoopbackUrl(target.url)) return undefined;
    const r = await (o.fetch ?? fetch)(new URL(`${target.url.replace(/\/+$/, "")}${path}`), {
      method: "POST",
      headers: { authorization: `Bearer ${target.token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      redirect: "error",
      signal: stop ? AbortSignal.any([stop, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
    });
    if (r.status !== 200) {
      await r.body?.cancel();
      return undefined;
    }
    return (await r.json()) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/**
 * Where the chat's next turn may run.
 *
 * @param o - Whether and where kesherd runs, and the chat's model.
 * @returns The delegate; undefined when this turn runs in the app (kesherd off, not a model server here).
 */
export function kesherdTurns(o: KesherdTurnOptions): TurnDelegate | undefined {
  if (!o.enabled) return undefined;
  let found: { provider: OpenAICompatibleProvider; providerModelId: string };
  try {
    const { provider, providerModelId } = o.registry.resolve(o.modelId);
    if (!(provider instanceof OpenAICompatibleProvider)) return undefined;
    found = { provider, providerModelId };
  } catch {
    return undefined;
  }
  const { provider, providerModelId } = found;
  const engine = provider.localEndpoint();
  if (!engine) return undefined;
  let held: (() => void) | undefined;
  let watch: SlowWatch | undefined;
  // Whether the call under way has written anything.
  let written = false;
  const release = () => {
    watch?.stop();
    held?.();
    held = undefined;
  };
  const enter = async (signal: AbortSignal) => {
    release();
    written = false;
    // The silence counts from here, the wait for the engine included, as around the app's own call.
    watch = o.offer ? watchFirstWord(o.offer, o.slowMs) : undefined;
    held = await o.registry.enter(provider.id, signal);
    const now = provider.localEndpoint();
    // The engine moved (restarted on another port) since the turn started: the app's own loop takes it from here.
    return now?.port === engine.port ? now : undefined;
  };
  return {
    release,
    wrote() {
      written = true;
      watch?.word();
    },
    answered(chars, writeMs) {
      if (writeMs !== undefined) noteWritingSpeed(o.modelId, chars, writeMs);
    },
    failed(message) {
      if (!written && isOutOfMemory(message)) o.offer?.("oom");
    },
    async again(signal) {
      return !!(await enter(signal));
    },
    async start(spec) {
      const started = await post(o, "/v1/turns", { ...spec, port: engine.port, ...(engine.localhost ? { localhost: true } : {}), ...(engine.apiKey ? { apiKey: engine.apiKey } : {}) });
      if (typeof started?.turn !== "number" || typeof started.key !== "string") return undefined;
      const at = { turn: started.turn, key: started.key };
      let ended = false;
      // Stop must not wait for the poll that is in flight.
      const stopped = new AbortController();
      const link: DelegatedLink = {
        async next(answer) {
          let send = answer;
          while (!ended) {
            const got = await post(o, "/v1/turns/next", { ...at, wait: WAIT_SECONDS, ...(send === undefined ? {} : { answer: send }) }, stopped.signal);
            send = undefined;
            if (!got || !Array.isArray(got.items)) return undefined;
            ended = got.ended === true;
            if (got.items.length) return got.items as DelegatedItem[];
          }
          return undefined;
        },
        cancel() {
          if (!ended) void post(o, "/v1/turns/cancel", at);
          ended = true;
          stopped.abort();
        },
      };
      return link;
    },
    async prepare(messages, tools, signal) {
      const now = await enter(signal);
      if (!now) return undefined;
      const level = o.thinking?.();
      const at = (list: typeof tools): ProviderToolChatRequest => toolRequestFor(provider.id, providerModelId, provider.location, { messages, tools: list }, o.params, "main", level);
      return { request: at(tools), ...(tools.length ? { bare: { ...at([]), messages: [] } } : {}), ...(now.llama ? { llama: now.llama } : {}) };
    },
  };
}
