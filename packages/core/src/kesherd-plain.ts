/**
 * A plain chat answer (no tools) read by kesherd: `POST /api/chat` (K47) and `/v1/chat/completions` without tools
 * (K48), docs/KESHERD.md "Model routes". The route keeps its checks and writes the events to the client itself; only
 * where the events come from differs. Connections, and the order "the app lets it be sent, then the key", are a chat
 * turn's (kesherd-turns.ts). As the providers' own `chat`, no privacy guard runs on these two routes.
 *
 * Anything kesherd cannot do before its first event is asked by the app's provider instead.
 */
import type { DelegatedItem, DelegatedStart } from "@kesher/agent";
import { SERIAL_PROVIDERS, type Provider, type ProviderChatRequest, type ProviderToolChatRequest } from "@kesher/providers";
import type { AgentMessage, ChatStreamEvent } from "@kesher/shared";
import { kesherdTarget } from "./kesherd-probe.js";
import { kesherdTurns } from "./kesherd-turns.js";
import type { KesherServices } from "./services.js";

type Item = Omit<DelegatedItem, "ask"> & { ask?: { kind: string }; out?: ChatStreamEvent };

const number = (v: unknown) => v === undefined || Number.isFinite(v);

/** Whether the request is one kesherd writes exactly as the provider does (`/v1` passes a client's own values on). */
function plain(r: ProviderChatRequest): boolean {
  return number(r.temperature) && number(r.maxTokens) && r.messages.every((m) => ["system", "user", "assistant", "tool"].includes(m.role) && typeof m.content === "string");
}

/** The turns client for this request; undefined when the app makes the call. */
function delegateFor(services: Pick<KesherServices, "config" | "registry" | "kesherd">, modelId: string, provider: Provider, request: ProviderChatRequest): ReturnType<typeof kesherdTurns> {
  const { config, registry, kesherd } = services;
  // A service that takes one chat at a time is asked from the app, whose queue it is (rate-limit.ts).
  if (config?.kesherd?.enabled !== true || SERIAL_PROVIDERS.has(provider.id) || !plain(request)) return undefined;
  return kesherdTurns({
    enabled: true,
    target: kesherdTarget(config.kesherd, process.env),
    ...(kesherd ? { link: kesherd } : {}),
    registry,
    modelId,
    plain: request,
    cloud: { guard: (messages: AgentMessage[]) => messages, incognito: () => false },
    // The step is answered with the plain request itself (no tools): the delegate only hands it over.
    request: () => request as unknown as ProviderToolChatRequest,
  });
}

/**
 * The events of a plain chat answer, from kesherd when it can.
 *
 * @param services - The app's services.
 * @param modelId - The global model id.
 * @param provider - The model's provider (it has `chat`).
 * @param request - The request as the provider takes it.
 * @param signal - The client went away.
 * @returns What `provider.chat` would yield.
 */
export async function* plainChat(
  services: Pick<KesherServices, "config" | "registry" | "kesherd">,
  modelId: string,
  provider: Provider,
  request: ProviderChatRequest,
  signal?: AbortSignal,
): AsyncIterable<ChatStreamEvent> {
  const d = delegateFor(services, modelId, provider, request);
  const spec: DelegatedStart & { single: "plain" } = { single: "plain", maxSteps: 1, finalStepReport: false, sendFiles: false, manySteps: false, tools: [] };
  const link = signal?.aborted ? undefined : await d?.start(spec);
  if (d && link) {
    let said = false;
    let chars = 0;
    const cancel = () => link.cancel();
    signal?.addEventListener("abort", cancel);
    try {
      let answer: unknown;
      asking: while (!signal?.aborted) {
        const items = (await link.next(answer)) as Item[] | undefined;
        answer = undefined;
        if (!items) break;
        for (const i of items) {
          if (i.ask?.kind === "step") {
            answer = await d.prepare([], [], signal ?? new AbortController().signal);
            if (!answer) break asking;
          } else if (i.out) {
            said = true;
            if (i.out.type === "delta") chars += i.out.text.length;
            yield i.out;
          } else if (i.end?.ok) {
            d.release();
            // The app records no speed for a call it passes straight to the provider.
            d.answered(chars, undefined);
            return;
          }
        }
      }
    } catch {
      // Told apart below by what was already handed on.
    } finally {
      signal?.removeEventListener("abort", cancel);
      link.cancel();
      d.release();
    }
    if (signal?.aborted) return;
    if (said) {
      yield { type: "error", message: "The model's answer was cut off." };
      return;
    }
  }
  yield* provider.chat!(request, signal);
}
