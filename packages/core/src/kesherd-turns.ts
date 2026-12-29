/**
 * A chat's turn run by kesherd with a local model (design D5 stage D, docs/KESHERD.md "Chat turns"): kesherd asks the
 * engine and decides what happens next; the session keeps the chat and runs every tool itself (agent
 * delegated-turn.ts). Only behind `kesherd.enabled`, for a model server on this computer or the home network
 * (llama.cpp, LM Studio, Ollama and the like), or an OpenAI-compatible or Anthropic cloud connection. A cloud call leaves kesherd only after the app has
 * seen its messages and passed them through the privacy guard. Anything it cannot use is undefined, and the session
 * runs the turn itself.
 */
import type { DelegatedItem, DelegatedLink, TurnDelegate } from "@kesher/agent";
import { AnthropicProvider, OpenAICompatibleProvider, type ProviderChatRequest, type ProviderRegistry, type ProviderToolChatRequest, type ProviderToolChatResult } from "@kesher/providers";
import type { AgentMessage, ModelLocation, RerouteReason, ThinkingLevel, ToolSpec } from "@kesher/shared";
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
  /** What the app checks before every cloud call. Unset: a cloud model's turn runs in the app. */
  cloud?: {
    /** The privacy guard: the messages to send; throws when nothing may be sent. */
    guard(messages: AgentMessage[]): AgentMessage[] | Promise<AgentMessage[]>;
    /** The chat is private (incognito): it runs in the app, whose rules decide. */
    incognito(): boolean;
  };
  /** Set for a plain chat answer (kesherd-plain.ts): an Anthropic connection is then asked for a chat, not a turn. */
  plain?: ProviderChatRequest;
  /** The request of a call that is not a chat's step (kesherd-single.ts). Unset: a chat's. */
  request?: (providerId: string, providerModelId: string, location: ModelLocation, messages: AgentMessage[], tools: ToolSpec[]) => ProviderToolChatRequest;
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
 * @returns The delegate; undefined when this turn runs in the app (kesherd off, a connection kesherd cannot ask).
 */
export function kesherdTurns(o: KesherdTurnOptions): TurnDelegate | undefined {
  if (!o.enabled) return undefined;
  let found: { provider: OpenAICompatibleProvider | AnthropicProvider; providerModelId: string };
  try {
    const { provider, providerModelId } = o.registry.resolve(o.modelId);
    if (!(provider instanceof OpenAICompatibleProvider) && !(provider instanceof AnthropicProvider)) return undefined;
    found = { provider, providerModelId };
  } catch {
    return undefined;
  }
  const { provider, providerModelId } = found;
  const local = () => (provider instanceof OpenAICompatibleProvider ? provider.localEndpoint() : undefined);
  const engine = local();
  // A server on the home network: kesherd gets the connection's id and reads the address from the settings.
  const homeNow = () => (provider instanceof OpenAICompatibleProvider ? provider.homeEndpoint() : undefined);
  const home = engine ? undefined : homeNow();
  const cloud = !engine && !home && o.cloud && !o.cloud.incognito() && (provider instanceof AnthropicProvider || provider.cloudEndpoint()) ? o.cloud : undefined;
  if (!engine && !home && !cloud) return undefined;
  // Still the same connection, allowed by business mode, and the chat not made private since.
  const stillCloud = () => {
    try {
      return !!cloud && !cloud.incognito() && o.registry.resolve(o.modelId).provider === provider;
    } catch {
      return false;
    }
  };
  // The request of the step under way, and what records an Anthropic answer.
  let request: ProviderToolChatRequest | undefined;
  let record: ((usage: NonNullable<ProviderToolChatResult["usage"]>) => void) | undefined;
  // The answer to kesherd's `send`: what this call may carry, or nothing at all.
  const allow = async (messages: AgentMessage[], tools: string[], signal: AbortSignal): Promise<unknown> => {
    record = undefined;
    try {
      if (!stillCloud()) return { no: true };
      const guarded = await cloud!.guard(messages);
      if (provider instanceof AnthropicProvider) {
        if (o.plain) {
          const { apiKey, defaultMaxTokens } = await provider.outsideChat({ ...o.plain, messages: guarded }, signal);
          return { messages: guarded, key: apiKey, defaultMaxTokens };
        }
        if (!request) return { no: true };
        const { apiKey, answered, ...settings } = await provider.outside({ ...request, messages: guarded, tools: request.tools.filter((t) => tools.includes(t.name)) }, signal);
        record = answered;
        return { messages: guarded, key: apiKey, ...settings };
      }
      const endpoint = provider.cloudEndpoint();
      if (!endpoint) return { no: true };
      return { messages: guarded, ...(endpoint.apiKey ? { key: endpoint.apiKey } : {}) };
    } catch {
      // The app's own loop runs the same checks and shows their error.
      return { no: true };
    }
  };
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
    if (home) {
      const now = homeNow();
      // The address changed since the turn started: the app's own loop takes it from here.
      return now?.url === home.url ? now : undefined;
    }
    if (!engine) return stillCloud() ? { llama: undefined } : undefined;
    const now = local();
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
      if (cloud && provider instanceof OpenAICompatibleProvider) provider.answeredOk();
      if (writeMs !== undefined) noteWritingSpeed(o.modelId, chars, writeMs);
    },
    failed(message) {
      if (!written && isOutOfMemory(message)) o.offer?.("oom");
    },
    async again(signal) {
      return !!(await enter(signal));
    },
    async start(spec) {
      // For the home network and the cloud only the connection's id: kesherd reads its address from the settings.
      const where = engine ? { port: engine.port, ...(engine.localhost ? { localhost: true } : {}), ...(engine.apiKey ? { apiKey: engine.apiKey } : {}) } : home ? { server: provider.id, ...(home.apiKey ? { apiKey: home.apiKey } : {}) } : { cloud: provider.id };
      const started = await post(o, "/v1/turns", { ...spec, ...where });
      if (typeof started?.turn !== "number" || typeof started.key !== "string") return undefined;
      const at = { turn: started.turn, key: started.key };
      let ended = false;
      // Stop must not wait for the poll that is in flight.
      const stopped = new AbortController();
      // An answer to `send` that waits until the session has taken the items that came with the question.
      let waiting: unknown;
      const link: DelegatedLink = {
        async next(answer) {
          let send = answer ?? waiting;
          waiting = undefined;
          while (!ended) {
            const got = await post(o, "/v1/turns/next", { ...at, wait: WAIT_SECONDS, ...(send === undefined ? {} : { answer: send }) }, stopped.signal);
            send = undefined;
            if (!got || !Array.isArray(got.items)) return undefined;
            ended = got.ended === true;
            const items = got.items as Array<Omit<DelegatedItem, "ask"> & { ask?: DelegatedItem["ask"] | { kind: "send"; messages?: AgentMessage[]; tools?: string[] } }>;
            // Before the question below: an answer's usage belongs to the call already let through.
            for (const i of items) {
              const usage = i.reply?.reply.usage;
              if (usage) record?.(usage as NonNullable<ProviderToolChatResult["usage"]>);
            }
            const asked = items.at(-1)?.ask;
            if (asked?.kind === "send") {
              items.pop();
              send = await allow(asked.messages ?? [], asked.tools ?? [], stopped.signal);
              if (items.length) waiting = send;
            }
            if (items.length) return items as DelegatedItem[];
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
      const at = (list: typeof tools): ProviderToolChatRequest =>
        o.request ? o.request(provider.id, providerModelId, provider.location, messages, list) : toolRequestFor(provider.id, providerModelId, provider.location, { messages, tools: list }, o.params, "main", level);
      request = at(tools);
      // kesherd writes the body itself: give it the answer limit the app's own call would send. api.openai.com needs
      // another field name, which kesherd does not write yet.
      if (cloud && provider instanceof OpenAICompatibleProvider && request.maxTokens === undefined && !provider.wantsCompletionTokens) {
        const limit = await provider.answerLimitFor(request);
        if (limit !== undefined) request = { ...request, maxTokens: limit };
      }
      return { request, ...(tools.length ? { bare: { ...at([]), messages: [] } } : {}), ...(now.llama ? { llama: now.llama } : {}) };
    },
  };
}
