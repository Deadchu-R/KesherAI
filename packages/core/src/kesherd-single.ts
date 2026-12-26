/**
 * One model call of a route run by kesherd (K47: inline suggestion, next edit, span edit; K48: `/v1/messages` and
 * `/v1/chat/completions` with tools; K93: the git panel's commit message, review and pull request texts; K38: a chat's side question),
 * docs/KESHERD.md "Model routes": kesherd builds the prompt, asks the model and
 * shapes the answer; the route keeps its checks, limits and model choice. Which connections, and what is checked
 * before a cloud call, are a chat turn's (kesherd-turns.ts). Anything kesherd cannot do is undefined, and the route
 * makes the call itself.
 */
import type { DelegatedItem, DelegatedStart } from "@kesher/agent";
import { thinkingLevels, type AgentMessage } from "@kesher/shared";
import { kesherdTarget } from "./kesherd-probe.js";
import { kesherdTurns, type KesherdTurnOptions } from "./kesherd-turns.js";
import { toolRequestFor } from "./model-turn.js";
import { guardMessages } from "./privacy-guard.js";
import type { KesherServices } from "./services.js";

/** A route's call. */
export interface SingleCall {
  services: Pick<KesherServices, "config" | "registry" | "kesherd">;
  modelId: string;
  kind: "inline" | "nextEdit" | "spanEdit" | "messages" | "chat" | "commit" | "review" | "prText" | "side";
  /** What kesherd makes the request from. */
  input: Record<string, unknown>;
  signal: AbortSignal;
  /** What the route may stream on, as it comes. */
  onOut?: (out: string) => void;
}

type Item = Omit<DelegatedItem, "ask"> & { ask?: { kind: string; messages?: AgentMessage[]; tools?: Parameters<NonNullable<KesherdTurnOptions["request"]>>[4] }; out?: string; result?: Record<string, unknown> };

/**
 * The request as the route's own call builds it.
 *
 * `/v1/chat/completions` calls the provider with the client's own messages and settings; the other routes go through
 * `modelTurnFor` (a helper job: thinking off, the privacy guard before a cloud call).
 */
function delegateFor(c: SingleCall): ReturnType<typeof kesherdTurns> {
  const { config, registry, kesherd } = c.services;
  if (config?.kesherd?.enabled !== true) return undefined;
  const direct = c.kind === "chat";
  return kesherdTurns({
    enabled: true,
    target: kesherdTarget(config.kesherd, process.env),
    ...(kesherd ? { link: kesherd } : {}),
    registry,
    modelId: c.modelId,
    cloud: { guard: (messages) => (direct ? messages : guardMessages(c.modelId, messages, { unattended: false }).messages), incognito: () => false },
    request: (providerId, providerModelId, location, messages, tools) => {
      if (direct) {
        const body = c.input.body as { temperature?: number; max_tokens?: number };
        return { providerModelId, messages, tools, ...(body.temperature !== undefined ? { temperature: body.temperature } : {}), ...(body.max_tokens !== undefined ? { maxTokens: body.max_tokens } : {}) };
      }
      const level = thinkingLevels(providerId, providerModelId, location).includes("off") ? "off" : undefined;
      return toolRequestFor(providerId, providerModelId, location, { messages, tools }, undefined, undefined, level);
    },
  });
}

/**
 * Runs a route's model call in kesherd.
 *
 * @param c - The call.
 * @returns The route's result; undefined when there is none (kesherd off or unable, the call failed, or `signal` was
 *   aborted). The caller makes the call itself then, unless it already streamed something on or was stopped.
 */
export async function kesherdSingle(c: SingleCall): Promise<Record<string, unknown> | undefined> {
  const d = delegateFor(c);
  if (!d || c.signal.aborted) return undefined;
  const spec: DelegatedStart & { single: SingleCall["kind"] } = { single: c.kind, maxSteps: 1, finalStepReport: false, sendFiles: false, manySteps: false, tools: [] };
  const link = await d.start(spec);
  if (!link) return undefined;
  const cancel = () => link.cancel();
  c.signal.addEventListener("abort", cancel);
  try {
    let answer: unknown;
    let result: Record<string, unknown> | undefined;
    while (!c.signal.aborted) {
      const items = (await link.next(answer)) as Item[] | undefined;
      answer = undefined;
      if (!items) return undefined;
      for (const i of items) {
        if (i.ask?.kind === "job") answer = c.input;
        else if (i.ask?.kind === "step") {
          answer = await d.prepare(i.ask.messages ?? [], i.ask.tools ?? [], c.signal);
          if (!answer) return undefined;
        } else if (i.out !== undefined) c.onOut?.(i.out);
        else if (i.reply) {
          d.release();
          // The app records no speed for a call it passes straight to the provider.
          d.answered(i.reply.reply.text.length, c.kind === "chat" ? undefined : i.reply.writeMs);
        } else if (i.result) result = i.result;
        else if (i.end) return i.end.ok ? result : undefined;
      }
    }
    return undefined;
  } catch {
    return undefined;
  } finally {
    c.signal.removeEventListener("abort", cancel);
    link.cancel();
    d.release();
  }
}

/**
 * A signal for a client that went away before its answer was written.
 *
 * @param raw - The response.
 * @returns Aborted when it closed unfinished.
 */
export function clientGone(raw: { on(event: "close", listener: () => void): unknown; writableFinished: boolean }): AbortSignal {
  const gone = new AbortController();
  raw.on("close", () => {
    if (!raw.writableFinished) gone.abort();
  });
  return gone.signal;
}
