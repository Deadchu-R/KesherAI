/**
 * The model function an agent session calls for each turn: resolves the model in the provider registry, passes
 * the tools when the provider can call tools, and reports the measured writing speed. Moved out of
 * conversations.ts (t7); conversations.ts re-exports what it exported before.
 */
import { isModelGone, markModelGone } from "./model-gone.js";
import type { PersonaParams } from "./personas.js";
import { type ModelTurn } from "@kesher/agent";
import { OTHER_SCRIPTS_BIAS, type RerouteReason, isReasoningModel, samplingFor, thinkingLevels, type ModelLoadSettings, type ModelLocation, type ThinkingLevel, trainingRiskOf } from "@kesher/shared";
import type { ProviderRegistry, ProviderToolChatRequest, SlotKind } from "@kesher/providers";
import { isFreeCloudModel } from "./free-cloud.js";
import { isOutOfMemory, watchFirstWord } from "./reroute-offer.js";
import { assertCodeMayGo, codeHeldBack, guardMessages, refreshPublished } from "./privacy-guard.js";

/**
 * The most tokens one turn of a local (llama.cpp) model may write, reasoning included. A thinking model once wrote
 * 15,306 tokens of reasoning before one tool call; at this limit the turn ends and the session asks for a brief
 * answer (`truncated`, session.ts). Cloud models keep their own limits.
 */
export const LOCAL_TURN_MAX_TOKENS = 8192;

let speedRecorder: ((modelId: string, tokens: number, ms: number) => void) | undefined;

/**
 * Where measured speeds go (the server keeps them per model, for "measured
 * N tokens/s" next to models instead of an estimate).
 *
 * @param fn - Gets the model, the tokens it wrote (about), and the time it took.
 */
export function onModelSpeed(fn: typeof speedRecorder): void {
  speedRecorder = fn;
}

/**
 * Records how fast one answer was written, when it is long enough to tell.
 *
 * @param modelId - Global model id.
 * @param chars - The characters written.
 * @param ms - From the first word to the end.
 */
export function noteWritingSpeed(modelId: string, chars: number, ms: number): void {
  if (chars > 200 && ms > 500) speedRecorder?.(modelId, Math.round(chars / 4), ms);
}

let settingsOf: ((modelFile: string) => ModelLoadSettings | undefined) | undefined;

/**
 * Where a local model's own saved settings come from, so a sampling preset (sampling-presets.ts) is applied only
 * when the user has not set sampling for that model.
 *
 * @param fn - Gets the model's file name (with `.gguf`), returns its saved load settings.
 */
export function onModelSettings(fn: typeof settingsOf): void {
  settingsOf = fn;
}

/**
 * Builds the model function an agent session calls for each turn. Providers
 * with tool calling get the tools; chat-only providers (some plugins) still
 * work, just without tools.
 *
 * @param registry - Provider registry.
 * @param modelId - Global model id.
 * @param params - A persona's sampling settings, if any.
 * @param slotKind - Who asks (the chat's main model, a helper, or other), so llama.cpp keeps each kind's prompt
 *   cache in its own slot. Default `other`.
 * @param opts.thinking - The chat's thinking level, read at each call (it can change mid-chat; thinking.ts). Unset
 *   means a helper job: thinking is turned off for models that can (a short direct answer).
 * @param opts.unattended - No one watches the run (task inbox, self-work): read by the privacy guard at each call.
 * @param opts.codeFolder - The code session's folder, read at each call: without the user's yes its requests reach no
 *   service that may train, the free cloud pool included (code-consent.ts).
 * @param opts.redirect - A turn to use instead of this model while it returns one (the user tapped "answer through the
 *   free cloud", conversations.ts); never for a chat that may not go to the cloud.
 * @param opts.offer - Called once when this (local) model is silent for 8 s or runs out of memory, so the chat can offer
 *   the free cloud (reroute-offer.ts). It never changes the call itself.
 * @param opts.gone - Another model's turn to retry once on when this model is retired (404 "no longer available"); the
 *   model is remembered as gone either way (model-gone.ts).
 * @returns The turn function.
 */
export function modelTurnFor(registry: ProviderRegistry, modelId: string, params?: PersonaParams, slotKind?: SlotKind, opts: { thinking?: () => ThinkingLevel | undefined; noCloud?: () => boolean; fallback?: () => ModelTurn | undefined; unattended?: () => boolean; codeFolder?: () => string | undefined; workFolder?: () => string | undefined; gone?: (modelId: string) => Promise<ModelTurn | undefined> | ModelTurn | undefined; redirect?: () => ModelTurn | undefined; offer?: (reason: RerouteReason) => void } = {}): ModelTurn {
  // Only the chat's own model passes a thinking level (the user's choice). Every other caller (router, inline code,
  // translator, titles, summaries, reports) wants a short direct answer, so a reasoning model gets thinking off.
  const inner = rawTurnFor(registry, modelId, params, slotKind, opts.thinking ?? (() => "off"));
  return async (req, signal, onText) => {
    // A chat marked "never to the cloud" (incognito) is never sent to a free cloud provider, even when it is picked.
    if (isFreeCloudModel(modelId) && opts.noCloud?.()) throw new Error("This chat is private (incognito): it is never sent to the cloud. Choose a local model.");
    // A service that may train on what it is sent gets sensitive things hidden (or nothing at all): privacy-guard.ts.
    // The user tapped "answer through the free cloud" for this turn (never for an incognito chat).
    const unattended = opts.unattended?.() === true;
    const codeFolder = opts.codeFolder?.();
    // The free cloud pool mixes services, some of which train: a folder not allowed to train never goes to it.
    const noPool = opts.noCloud?.() === true || codeHeldBack("freecloud/pool", codeFolder, unattended);
    if (isFreeCloudModel(modelId)) assertCodeMayGo(modelId, codeFolder, unattended);
    const moved = noPool ? undefined : opts.redirect?.();
    if (moved) return moved(req, signal, onText);
    if (unattended && trainingRiskOf(modelId)) await refreshPublished();
    const guarded = guardMessages(modelId, req.messages, { unattended, codeFolder, workFolder: opts.workFolder?.() });
    if (guarded.hidden) req = { ...req, messages: guarded.messages };
    let first = 0;
    let chars = 0;
    // A local model that stays silent is offered a free cloud turn (the user decides; see reroute-offer.ts).
    const offerable = !!opts.offer && !isFreeCloudModel(modelId) && !noPool;
    const once = async () => {
      const watch = offerable ? watchFirstWord(opts.offer!) : undefined;
      try {
        return await inner(req, signal, (t) => {
          if (!first) first = Date.now();
          chars += t.length;
          watch?.word();
          onText(t);
        });
      } finally {
        watch?.stop();
      }
    };
    let r;
    try {
      r = await once();
    } catch (err) {
      const msg = (err as Error).message ?? "";
      if (offerable && chars === 0 && !signal?.aborted && isOutOfMemory(msg)) opts.offer!("oom");
      // A retired model: never end the turn with it. Remember it, and retry once on the next model of the route.
      if (isModelGone(msg) && !signal?.aborted && chars === 0) {
        markModelGone(modelId);
        const alt = await opts.gone?.(modelId);
        console.warn(`[kesher] model ${modelId} is gone (${msg.slice(0, 120)}); ${alt ? "retrying on another model" : "no other model to retry on"}`);
        if (alt) return alt(req, signal, onText);
      }
      // Nothing listens there at all (LM Studio or Ollama not running): say so, not "the conversation is too long"
      // (found on the PC: a night routine on an LM Studio model, with LM Studio closed).
      const code = (err as { cause?: { code?: string } }).cause?.code;
      if ((code === "ECONNREFUSED" || /ECONNREFUSED/.test(msg)) && !signal?.aborted && chars === 0) {
        // The user allowed free cloud helpers when the local model is off (Settings), and this chat may go to the cloud.
        const alt = noPool ? undefined : opts.fallback?.();
        if (alt) return alt(req, signal, onText);
        if (offerable) opts.offer!("off");
      }
      if (code === "ECONNREFUSED" || /ECONNREFUSED/.test(msg)) {
        throw new Error(`The model server for ${modelId} is not running (nothing answers at its address). Start it (e.g. LM Studio or Ollama), or choose another model for this chat or routine.`);
      }
      // The model server dropped the connection (a local server restarting, or out of memory/context).
      const dropped = /terminated|ECONNRESET|socket hang up|fetch failed|other side closed/i.test(msg);
      if (!dropped || signal?.aborted) throw err;
      // Little or nothing was written yet: try once more, after a moment.
      if (chars < 200) {
        await new Promise((res) => setTimeout(res, 3000));
        try {
          r = await once();
        } catch (again) {
          throw new Error(`The model server closed the connection twice (${(again as Error).message}). ${droppedWhy(registry, modelId, "start a new chat")}`);
        }
      } else {
        throw new Error(`The model server closed the connection while answering (${msg}). ${droppedWhy(registry, modelId, 'say "continue", start a new chat')}`);
      }
    }
    // Speed of writing (after the first word), so reading a long prompt does not count against it.
    noteWritingSpeed(modelId, chars, first ? Date.now() - first : 0);
    return r;
  };
}

/**
 * The request a provider with tool calling gets for one turn: the model's sampling preset, a persona's own settings,
 * thinking, and the other-alphabets bias for a Hebrew answer. Also what kesherd sends when it runs the turn.
 *
 * @param providerId - The provider's id.
 * @param providerModelId - The model's name there.
 * @param location - Where it runs.
 * @param req - The turn's messages, tools and limits.
 * @param params - A persona's sampling settings, if any.
 * @param slotKind - Who asks.
 * @param level - The chat's thinking level.
 * @returns The request.
 */
export function toolRequestFor(providerId: string, providerModelId: string, location: ModelLocation, req: Parameters<ModelTurn>[0], params?: PersonaParams, slotKind?: SlotKind, level?: ThinkingLevel): ProviderToolChatRequest {
  // A persona's own settings (temperature, top_p, stop), when it has them.
  const sampling = { ...(params?.temperature !== undefined ? { temperature: params.temperature } : {}), ...(params?.topP !== undefined ? { topP: params.topP } : {}), ...(params?.stop?.length ? { stop: params.stop } : {}) };
  // A Hebrew answer from a local llama.cpp model: other alphabets made unlikely (language confusion).
  // KesherAI's own note lines (the date, the language reminder) are English and do not count (agent session.ts).
  const said = ([...req.messages].reverse().find((m) => m.role === "user")?.content ?? "").replace(/\[KesherAI\][^\n]*/g, "");
  const he = (said.match(/[\u0590-\u05FF]/g) ?? []).length;
  const hebrew = providerId === "llamacpp" && he >= 2 && he >= (said.match(/[A-Za-z]/g) ?? []).length;
  // Only for a local model the menu offers levels for (a cloud model or an unknown family is left as it is).
  const thinking = level && thinkingLevels(providerId, providerModelId, location).includes(level) ? level : undefined;
  // The vendor's sampling for this family (local llama.cpp only; a persona's or the user's own settings win).
  const preset = providerId === "llamacpp" ? samplingFor(providerModelId, { agent: req.tools.length > 0, thinking: thinking ? thinking !== "off" : isReasoningModel(providerModelId) }, settingsOf?.(`${providerModelId.replace(/\.gguf$/i, "")}.gguf`), params) : {};
  return { providerModelId, messages: req.messages, tools: req.tools, ...preset, ...sampling, ...(providerId === "llamacpp" ? { maxTokens: req.maxTokens ?? LOCAL_TURN_MAX_TOKENS } : req.maxTokens ? { maxTokens: req.maxTokens } : {}), ...(hebrew ? { logitBias: OTHER_SCRIPTS_BIAS } : {}), ...(slotKind ? { slotKind } : {}), ...(thinking ? { thinking } : {}), ...(req.jsonSchema ? { jsonSchema: req.jsonSchema } : {}), ...(req.thinkingBudget ? { thinkingBudget: req.thinkingBudget } : {}), ...(req.temperature !== undefined ? { temperature: req.temperature } : {}) };
}

/** Why a connection dropped, as far as it can be told: only a model on this computer is likely out of context. */
function droppedWhy(registry: ProviderRegistry, modelId: string, then: string): string {
  let local = false;
  try {
    local = registry.resolve(modelId).provider.location === "local";
  } catch {
    // An unknown connection: the cloud words.
  }
  return local ? `This often means the conversation is longer than the model's context: ${then}, or load the model with a bigger context.` : "The network or the model's service dropped; try again in a moment.";
}

function rawTurnFor(registry: ProviderRegistry, modelId: string, params?: PersonaParams, slotKind?: SlotKind, thinkingOf?: () => ThinkingLevel | undefined): ModelTurn {
  return async (req, signal, onText) => {
    const { provider, providerModelId } = registry.resolve(modelId);
    // A persona's own settings (temperature, top_p, stop), when it has them.
    const sampling = { ...(params?.temperature !== undefined ? { temperature: params.temperature } : {}), ...(params?.topP !== undefined ? { topP: params.topP } : {}), ...(params?.stop?.length ? { stop: params.stop } : {}) };
    if (provider.chatWithTools) return provider.chatWithTools(toolRequestFor(provider.id, providerModelId, provider.location, req, params, slotKind, thinkingOf?.()), signal, onText);
    if (!provider.chat) throw new Error(`${modelId} is not a chat model.`);
    let text = "";
    const messages = req.messages
      .filter((m) => m.role !== "tool")
      .map((m) => ({ role: m.role, content: m.content }));
    const level = thinkingOf?.();
    const thinking = level && thinkingLevels(provider.id, providerModelId, provider.location).includes(level) ? level : undefined;
    for await (const ev of provider.chat({ providerModelId, messages, ...(sampling.temperature !== undefined ? { temperature: sampling.temperature } : {}), ...(req.maxTokens ? { maxTokens: req.maxTokens } : {}), ...(thinking ? { thinking } : {}) }, signal)) {
      if (ev.type === "delta") {
        text += ev.text;
        onText(ev.text);
      } else if (ev.type === "error") throw new Error(ev.message);
    }
    return { text, toolCalls: [] };
  };
}
