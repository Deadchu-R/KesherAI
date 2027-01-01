import { textToolCalls } from "./text-tool-calls.js";
import { inTailnet, makeModelId, parseTailnet, thinkingFields, type ThinkingLevel, type AgentMessage, type ChatStreamEvent, type ModelInfo, type ModelLocation, type ToolCall } from "@kesher/shared";
import type {
  Provider,
  ProviderChatRequest,
  ProviderConfig,
  ProviderFactory,
  ProviderToolChatRequest,
  ProviderToolChatResult,
  ProviderUsage,
  SlotKind,
} from "./provider.js";
import { parseToolArguments } from "./tool-args.js";
import { stableTools } from "./stable-tools.js";
import { fetchFollow, fetchOk, keyRefusals, readSSE, type HttpError } from "./sse.js";
import { SERIAL_PROVIDERS, providerLine } from "./rate-limit.js";
import { ThinkSplitter } from "./think-split.js";
import { answerLimit, fallbackLimits, statedLimits, withoutLimit, type ModelLimits } from "./output-limits.js";
import { GROUNDING_MODELS, GROUNDING_REDIRECT_HOST, groundingBody, groundingError, parseGrounding, type GroundedHit } from "./gemini-grounding.js";

/**
 * Provider for any server that speaks the OpenAI Chat Completions API.
 *
 * This one adapter covers llama.cpp's `llama-server`, LM Studio, Ollama
 * (through its `/v1` endpoint), vLLM, LocalAI, OpenAI, OpenRouter, Groq and
 * many more — see `presets.ts` for ready-made configs.
 *
 * Options (`ProviderConfig.options`):
 * - `headers` (`Record<string, string>`): extra headers sent with every request.
 * - `llamaCpp` (`{ slots?: () => number; parallelChats?: () => number }`): the server is llama.cpp's `llama-server`
 *   (KesherAI's own engine). Requests then ask it to keep the prompt cache (`cache_prompt`) and, when it has enough
 *   slots, pin each agent kind to its own slot (`id_slot`; see {@link llamaCppFields}). Never set for other servers:
 *   they may reject unknown fields.
 *
 * - `maxTokens` (number): the user's own answer limit for every model of the connection (see {@link OpenAICompatibleProvider.answerLimitFor}).
 *
 * Models whose id contains `embed` are listed in the `embedding` category;
 * everything else in `chat`.
 *
 * Tool calling uses the standard `tools` / `tool_calls` fields. llama.cpp
 * needs `--jinja` for it (Kesher's managed llama-server always sets it).
 */
export class OpenAICompatibleProvider implements Provider {
  readonly id: string;
  readonly name: string;
  readonly location: ModelLocation;
  readonly capabilities = { chat: true, tools: true };
  private readonly baseUrl: string;
  private readonly headers: Record<string, string>;
  /** The connection's settings add headers. */
  private readonly ownHeaders: boolean;
  /** Whether chats carry `x-opencode-session` (OpenCode's own endpoints). */
  private readonly sessionHeader: boolean;
  /** Whether the connection has a key (it is never kept outside {@link headers}). */
  private readonly hasKey: boolean;
  /** How long to keep trying while the server cannot be reached (the main KesherAI restarting for an update). */
  private readonly waitMs: number;
  /** Set for llama.cpp's server: how many slots it has now (see {@link llamaCppFields}). */
  private readonly llamaCpp?: { slots?: () => number; parallelChats?: () => number };
  /** Google's Gemini API only: the key, for the native search-grounding request ({@link googleSearch}). Never logged. */
  private readonly geminiKey?: string;
  /** Set only on a Gemini API connection with a key: Google Search grounding (see {@link Provider.webSearch}). */
  readonly webSearch?: (query: string, signal?: AbortSignal) => Promise<GroundedHit[]>;

  /** The user's own answer limit (`options.maxTokens`). */
  private readonly ownLimit?: number;

  /**
   * The answer limit to send for a request that sets none (cloud services only; llama.cpp has its own): the user's,
   * else the model's maximum as the service's list states it (else the fallback table), within the context left.
   * The list is read once when it was not listed yet; a list that cannot be read keeps the last known limits.
   *
   * @param request - The model, messages and tools.
   * @returns The limit, or undefined to send none.
   */
  async answerLimitFor(request: { providerModelId: string; messages: ReadonlyArray<{ content: string; images?: unknown[] }>; tools?: unknown[] }): Promise<number | undefined> {
    if (this.llamaCpp || this.location !== "cloud") return undefined;
    const tried = listTried.get(this.baseUrl);
    if (tried === undefined || Date.now() - tried > LIST_AGAIN_MS) {
      await this.listModels(AbortSignal.timeout(5000)).catch(() => undefined);
    }
    const stated = knownLimits.get(`${this.baseUrl}\n${request.providerModelId}`) ?? {};
    const chars = request.messages.reduce((n, m) => n + m.content.length, JSON.stringify(request.tools ?? []).length);
    const pictures = request.messages.reduce((n, m) => n + (m.images?.length ?? 0), 0);
    const limits = { ...fallbackLimits(request.providerModelId), ...stated };
    // The user's own limit wins, cut to what the service states for this model and to the room left.
    if (this.ownLimit) return answerLimit({ ...limits, output: Math.min(this.ownLimit, stated.output ?? this.ownLimit) }, chars, pictures) ?? this.ownLimit;
    return answerLimit(limits, chars, pictures);
  }

  /**
   * What the connection's answer-limit setting shows.
   *
   * @param signal - Stops the list read.
   * @returns The user's limit and the largest the service's models take (stated, else the table), or undefined where no
   *   limit is sent (llama.cpp, a server of the user's).
   */
  async limitSetting(signal?: AbortSignal): Promise<{ own?: number; published?: number; known?: number } | undefined> {
    if (this.llamaCpp || this.location !== "cloud") return undefined;
    const models = await this.listModels(signal).catch(() => []);
    const stated = [...knownLimits].filter(([k]) => k.startsWith(`${this.baseUrl}\n`)).flatMap(([, l]) => l.output ?? []);
    const published = stated.length ? Math.max(...stated) : undefined;
    const known = published ?? (Math.max(0, ...models.map((m) => fallbackLimits(m.providerModelId).output ?? 0)) || undefined);
    return { ...(this.ownLimit ? { own: this.ownLimit } : {}), ...(published ? { published } : {}), ...(known ? { known } : {}) };
  }

  /** OpenAI's own API names the limit `max_completion_tokens`. */
  get wantsCompletionTokens(): boolean {
    return /(^api\.openai\.com|\.openai\.azure\.com)$/i.test(hostOf(this.baseUrl));
  }

  /** The body's limit field: the caller's, else {@link answerLimitFor}'s under the name this service takes. */
  private async limitField(request: Parameters<OpenAICompatibleProvider["answerLimitFor"]>[0] & { maxTokens?: number }): Promise<Record<string, number>> {
    if (request.maxTokens !== undefined) return { max_tokens: request.maxTokens };
    const limit = await this.answerLimitFor(request);
    if (limit === undefined) return {};
    return this.wantsCompletionTokens ? { max_completion_tokens: limit } : { max_tokens: limit };
  }

  /**
   * The tokens a model reads and writes together: what this service's list stated, else the known figure for its name.
   *
   * @param model - The provider's model id.
   * @returns The window, or undefined when nothing says.
   */
  contextWindow(model: string): number | undefined {
    return knownLimits.get(`${this.baseUrl}\n${model}`)?.context ?? fallbackLimits(model).context;
  }

  /**
   * The key of a cloud connection with no headers of its own (design D5: kesherd may then send its chat turns, with
   * the address it reads from the settings). Undefined for any other connection.
   */
  cloudEndpoint(): { apiKey?: string } | undefined {
    if (this.location !== "cloud" || this.llamaCpp || this.ownHeaders) return undefined;
    const { authorization } = this.headers;
    return authorization?.startsWith("Bearer ") ? { apiKey: authorization.slice("Bearer ".length) } : {};
  }

  /** A call made outside this provider was answered: the key is not refused. */
  answeredOk(): void {
    if (this.hasKey) keyRefusals.clear(this.id);
  }

  /**
   * The server's port and key (llama.cpp: its slots too), for a model server on this computer at
   * `http://127.0.0.1:<port>/v1` (or `localhost`) with no headers of its own (design D5: kesherd may then ask it).
   * Undefined for any other connection.
   */
  localEndpoint(): { port: number; localhost: boolean; apiKey?: string; llama?: { slots: number; parallelChats: number } } | undefined {
    const at = /^http:\/\/(127\.0\.0\.1|localhost):(\d{1,5})\/v1$/i.exec(this.baseUrl);
    const { authorization, "content-type": _type, ...others } = this.headers;
    if (this.location === "cloud" || !at || Object.keys(others).length || (authorization && !authorization.startsWith("Bearer "))) return undefined;
    const apiKey = authorization?.slice("Bearer ".length);
    const llama = this.llamaCpp ? { slots: this.llamaCpp.slots?.() ?? 0, parallelChats: this.llamaCpp.parallelChats?.() ?? 1 } : undefined;
    return { port: Number(at[2]), localhost: at[1]!.toLowerCase() === "localhost", ...(apiKey ? { apiKey } : {}), ...(llama ? { llama } : {}) };
  }

  /**
   * As {@link localEndpoint}, for a model server on the home network: `http://` to a private IPv4 literal, ending in
   * `/v1`. kesherd gets no address from this: it reads it from the settings and checks it itself.
   */
  homeEndpoint(): { url: string; apiKey?: string; llama?: { slots: number; parallelChats: number } } | undefined {
    const home = /^http:\/\/(10(\.\d{1,3}){3}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2}|(192\.168|169\.254)(\.\d{1,3}){2})(:\d{1,5})?(\/[\w.~-]+)*\/v1$/i;
    const { authorization, "content-type": _type, ...others } = this.headers;
    if (this.location === "cloud" || !home.test(this.baseUrl) || Object.keys(others).length || (authorization && !authorization.startsWith("Bearer "))) return undefined;
    const apiKey = authorization?.slice("Bearer ".length);
    const llama = this.llamaCpp ? { slots: this.llamaCpp.slots?.() ?? 0, parallelChats: this.llamaCpp.parallelChats?.() ?? 1 } : undefined;
    return { url: this.baseUrl, ...(apiKey ? { apiKey } : {}), ...(llama ? { llama } : {}) };
  }

  /**
   * @param config - Needs `baseUrl` ending in `/v1` (or the API's equivalent).
   * @throws Error if `baseUrl` is missing.
   */
  constructor(config: ProviderConfig) {
    if (!config.baseUrl) throw new Error(`Provider "${config.id}" needs a baseUrl`);
    this.id = config.id;
    this.name = config.name ?? config.id;
    // No saved location: an address on the internet is the cloud (Auto and privacy rules read this), else a server of the user's.
    this.location = config.location ?? (isOwnNetworkUrl(config.baseUrl ?? "") ? "server" : "cloud");
    this.baseUrl = config.baseUrl.replace(/\/+$/, "");
    this.waitMs = Number(config.options?.waitForServerMs ?? 0) || 0;
    const llama = config.options?.llamaCpp;
    if (llama) this.llamaCpp = typeof llama === "object" ? (llama as { slots?: () => number; parallelChats?: () => number }) : {};
    // OpenCode Go refuses chats without a stable per-conversation id ("MissingSessionID", 2026-11-22) and asks clients
    // to name themselves instead of a generic HTTP library (opencode.ai/docs/console/go, "Where can I use it").
    this.sessionHeader = /(^|\.)opencode\.ai$/i.test(hostOf(this.baseUrl));
    if (config.apiKey && hostOf(this.baseUrl) === "generativelanguage.googleapis.com") {
      this.geminiKey = config.apiKey;
      this.webSearch = (query, signal) => this.googleSearch(query, signal);
    }
    this.hasKey = !!config.apiKey;
    const own = Number(config.options?.maxTokens);
    if (Number.isInteger(own) && own > 0) this.ownLimit = own;
    this.ownHeaders = Object.keys((config.options?.headers as Record<string, string> | undefined) ?? {}).length > 0;
    // A connection saved again (maybe with a new key) starts without the old refusal.
    keyRefusals.clear(this.id);
    this.headers = {
      "content-type": "application/json",
      ...(this.sessionHeader ? { "user-agent": "KesherAI/1.0" } : {}),
      // OpenRouter asks apps to name themselves (openrouter.ai/docs/api-reference/overview, "Headers"): its rankings and
      // abuse checks read these two. Public project info only; a connection's own `options.headers` still win.
      ...(/(^|\.)openrouter\.ai$/i.test(hostOf(this.baseUrl)) ? { "http-referer": "https://github.com/Deadchu-R/KesherAI", "x-title": "KesherAI" } : {}),
      ...((config.options?.headers as Record<string, string> | undefined) ?? {}),
    };
    // The key wins over any `Authorization` in the connection's own headers (any casing, often an empty leftover), and a
    // pasted key loses its spaces and line breaks: GhostCLI answered 401 "Missing Authorization: Bearer <key>" (18.12).
    const key = config.apiKey?.trim();
    if (key) {
      for (const name of Object.keys(this.headers)) if (name.toLowerCase() === "authorization") delete this.headers[name];
      this.headers.authorization = `Bearer ${key}`;
    }
  }

  /**
       * The headers for one chat request: the shared ones, plus `x-opencode-session` for OpenCode's endpoints. Requests carry
       * no conversation id, so the id is a hash of the conversation's start (its first two messages), which stays the same
       * for every turn of one conversation and differs between conversations.
       *
       * DETERMINISTIC SESSION ID: For OpenCode Go endpoints (opencode.ai), this injects a stable `x-opencode-session`
       * header derived from the conversation's first two messages via {@link conversationKey}. This ensures retries
       * and failovers reuse the same session without re-running mutations, as the key is deterministic and stateless.
       *
       * CACHE PREFIX PRESERVATION: For Z.AI (api.z.ai) and Gemini (generativelanguage.googleapis.com), the same
       * conversation key stabilizes the prompt prefix across retries, preserving server-side cache hits. The header
       * is not sent for these providers (they use content-based caching), but the deterministic message ordering
       * in {@link chatHeaders} ensures the prefix remains identical on retry.
       */
      private chatHeaders(messages: ReadonlyArray<{ role?: unknown; content?: unknown }>): Record<string, string> {
        if (!this.sessionHeader) return this.headers;
        return { ...this.headers, "x-opencode-session": conversationKey(messages) };
      }

  /** @inheritDoc */
  /**
   * Google Search grounding on the Gemini API (gemini-grounding.ts): one request per query on the newest Flash alias,
   * the next alias only when Google says the model is missing or busy. A free-limit (429) or billing answer stops at
   * once with a plain reason, so nothing is retried against the quota and nothing is ever paid.
   *
   * @param query - The search query.
   * @param signal - Stops it.
   * @returns The pages found, each at its own address (Google's redirect links are followed once).
   */
  private async googleSearch(query: string, signal?: AbortSignal): Promise<GroundedHit[]> {
    const root = this.baseUrl.replace(/\/openai$/, "");
    let last = "Gemini search: no model answered.";
    for (const model of GROUNDING_MODELS) {
      const res = await fetch(`${root}/models/${model}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": this.geminiKey! },
        body: JSON.stringify(groundingBody(query)),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(45_000)]) : AbortSignal.timeout(45_000),
      });
      const text = await res.text();
      if (res.ok) {
        const hits = parseGrounding(text);
        return Promise.all(hits.map(async (h) => ({ ...h, url: await unwrapRedirect(h.url, signal) })));
      }
      last = groundingError(res.status, text);
      if (res.status !== 404 && res.status < 500) break;
    }
    throw new Error(last);
  }

  /**
   * A request that carries the key: {@link fetchOk}, plus the key-refused mark ({@link keyRefusals}). A 401 marks the
   * connection (the task inbox then stops sending it tasks) and says plainly where to fix it; a good answer clears it.
   */
  private async keyed(url: string, init: RequestInit): Promise<Response> {
    try {
      // A service or model that refuses `reasoning_effort` or the answer limit answers without it (both are wishes).
      const send = (body: RequestInit["body"], left: number): Promise<Response> =>
        fetchOk(url, { ...init, body }).catch((e: unknown) => {
          const { status, message } = e as HttpError;
          const without = left > 0 ? (withoutEffort(e, body) ?? withoutLimit(status, message, body)) : undefined;
          if (without === undefined) throw e;
          return send(without, left - 1);
        });
      const res = await send(init.body, 3);
      if (this.hasKey) keyRefusals.clear(this.id);
      return res;
    } catch (e) {
      const status = (e as Partial<HttpError>).status;
      if (status !== 401) throw e;
      const said = String((e as Error).message).replace(/^.*?→\s*/, "").slice(0, 200);
      keyRefusals.set(this.id, { at: Date.now(), status, message: said });
      throw Object.assign(new Error(`${this.name} refused the key (401: ${said}). Check the key and address in Settings > Connections; tasks wait until it works.`), { status, rateHeaders: (e as HttpError).rateHeaders });
    }
  }

  /**
   * Whether the server answers and, with a key, accepts it (never throws). The model list alone is not enough: some
   * services (GhostCLI) list models without a key, so a cloud connection with a key also sends an empty chat request,
   * which costs nothing: a refused key answers 401/403, an accepted one a 4xx about the missing model and messages.
   */
  async checkHealth(signal?: AbortSignal): Promise<boolean> {
    try {
      const res = await fetchFollow(`${this.baseUrl}/models`, { headers: this.headers, signal: signal ?? AbortSignal.timeout(2000) });
      if (!res.ok) return false;
      await res.body?.cancel().catch(() => undefined);
      if (!this.hasKey || this.location !== "cloud") return true;
      const probe = await fetchFollow(`${this.baseUrl}/chat/completions`, { method: "POST", headers: this.headers, body: "{}", signal: signal ?? AbortSignal.timeout(5000) });
      await probe.body?.cancel().catch(() => undefined);
      if (probe.status === 401 || probe.status === 403) {
        keyRefusals.set(this.id, { at: Date.now(), status: probe.status, message: "The service refused the key." });
        return false;
      }
      if (probe.status >= 500) return false;
      keyRefusals.clear(this.id);
      return true;
    } catch {
      return false;
    }
  }

  /** @inheritDoc */
  async listModels(signal?: AbortSignal): Promise<ModelInfo[]> {
    listTried.set(this.baseUrl, Date.now());
    const res = await fetchOk(`${this.baseUrl}/models`, { headers: this.headers, signal });
    const json = (await res.json()) as { data?: Array<{ id: string; owned_by?: string }> };
    for (const m of json.data ?? []) {
      const limits = statedLimits(m);
      if (limits.output || limits.context) knownLimits.set(`${this.baseUrl}\n${m.id}`, limits);
    }
    return (json.data ?? []).map((m) => ({
      id: makeModelId(this.id, m.id),
      providerId: this.id,
      providerModelId: m.id,
      name: m.id,
      category: /embed/i.test(m.id) ? "embedding" : "chat",
      location: this.location,
      ...detailsOf(m.owned_by, knownLimits.get(`${this.baseUrl}\n${m.id}`)),
    }));
  }

  /** @inheritDoc */
  async embed(request: { providerModelId: string; input: string[] }, signal?: AbortSignal): Promise<number[][]> {
    const res = await fetchOk(`${this.baseUrl}/embeddings`, {
      method: "POST",
      headers: this.headers,
      signal,
      body: JSON.stringify({ model: request.providerModelId, input: request.input }),
    });
    const json = (await res.json()) as { data?: Array<{ index?: number; embedding: number[] }> };
    const data = [...(json.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    if (data.length !== request.input.length) throw new Error(`The embedding model returned ${data.length} vectors for ${request.input.length} texts.`);
    return data.map((d) => d.embedding);
  }

  /** @inheritDoc */
  async *chat(request: ProviderChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    // A service that limits parallel chats (GhostCLI) gets one request at a time from the whole process.
    if (SERIAL_PROVIDERS.has(this.id)) {
      const release = await providerLine.acquire(this.id, signal);
      try {
        yield* this.chatNow(request, signal);
      } finally {
        release();
      }
      return;
    }
    yield* this.chatNow(request, signal);
  }

  /** One chat request, streamed (see {@link chat}, which may queue it first). */
  private async *chatNow(request: ProviderChatRequest, signal?: AbortSignal): AsyncIterable<ChatStreamEvent> {
    const res = await this.keyed(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: this.chatHeaders(request.messages),
      signal,
      body: JSON.stringify({
        model: request.providerModelId,
        messages: withNoThink(request.messages, request.providerModelId, request.thinking, !!this.llamaCpp).map((m) => ({
          role: m.role,
          content: m.content,
          ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
        })),
        temperature: request.temperature,
        ...(await this.limitField(request)),
        stream: true,
        stream_options: { include_usage: true },
        ...(this.llamaCpp ? llamaCppFields(undefined, this.llamaCpp.slots?.() ?? 0, this.llamaCpp.parallelChats?.() ?? 1) : {}),
        ...thinkingFields(request.thinking, !!this.llamaCpp),
      }),
    });
    if (!res.body) throw new Error("Empty response body");

    let usage: ProviderUsage | undefined;
    let answered = false;
    let thought = false;
    let cutOff = false;
    const split = new ThinkSplitter();
    for await (const data of readSSE(res.body)) {
      if (data === "[DONE]") break;
      const chunk = JSON.parse(data) as UsageReport & { choices?: Array<{ delta?: StreamDelta; finish_reason?: string | null }> };
      const choice = chunk.choices?.[0];
      if (choice?.finish_reason === "length") cutOff = true;
      const think = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
      if (think) {
        thought = true;
        yield { type: "reasoning", text: think };
      }
      if (choice?.delta?.content) {
        const part = split.push(choice.delta.content);
        if (part.reasoning) {
          thought = true;
          yield { type: "reasoning", text: part.reasoning };
        }
        if (part.text) {
          answered = true;
          yield { type: "delta", text: part.text };
        }
      }
      usage = readUsage(chunk, usage);
    }
    const rest = split.flush();
    if (rest.reasoning) yield { type: "reasoning", text: rest.reasoning };
    if (rest.text) {
      answered = true;
      yield { type: "delta", text: rest.text };
    }
    // The token budget ran out while the model was still thinking: say so, not an empty answer.
    if (cutOff && !answered && thought) {
      // Once more with less thinking, so there is room left for the answer.
      if (mayThinkLess(request.thinking)) {
        yield* this.chatNow({ ...request, thinking: "low" }, signal);
        return;
      }
      yield { type: "error", message: THINKING_BUDGET_MESSAGE };
      return;
    }
    yield { type: "done", ...(usage ? { usage } : {}) };
  }

  /** @inheritDoc */
  async chatWithTools(
    request: ProviderToolChatRequest,
    signal?: AbortSignal,
    onText?: (delta: string) => void,
  ): Promise<ProviderToolChatResult> {
    try {
      return await this.toolTurn(request, signal, onText);
    } catch (err) {
      // Nothing came out but thinking: once more with less of it, before the task counts as failed.
      if ((err as Error).message === THINKING_BUDGET_MESSAGE && mayThinkLess(request.thinking) && !signal?.aborted) return this.toolTurn({ ...request, thinking: "low" }, signal, onText);
      // A model without vision rejects the whole turn when a message carries a picture (e.g. a screenshot a
      // tool took): send it again with the pictures left out, so the work goes on.
      const hasImages = request.messages.some((m) => m.images?.length);
      if (!hasImages || !/image|vision|multimodal/i.test((err as Error).message) || signal?.aborted) throw err;
      const messages = request.messages.map((m) => (m.images?.length ? { ...m, images: undefined, content: `${m.content}\n(A picture was attached here, but this model cannot see pictures. Say so, and that on the Models page the 👁 button beside a downloaded model adds vision when its repository has it, or that a model with vision can be chosen.)` } : m));
      return this.toolTurn({ ...request, messages }, signal, onText);
    }
  }

  /**
   * Runs a request; while the server cannot be reached at all (connection
   * refused: it is restarting), tries again every few seconds for up to
   * `waitForServerMs`. Errors the server answered with are not retried.
   */
  private async reach<T>(go: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const until = Date.now() + this.waitMs;
    for (;;) {
      try {
        return await go();
      } catch (e) {
        const down = e instanceof TypeError || /ECONNREFUSED|ECONNRESET|fetch failed|socket hang up/i.test(String((e as Error).message) + String((e as { cause?: unknown }).cause ?? ""));
        if (!down || Date.now() > until || signal?.aborted) throw e;
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }

  private async toolTurn(
    request: ProviderToolChatRequest,
    signal?: AbortSignal,
    onText?: (delta: string) => void,
  ): Promise<ProviderToolChatResult> {
    // Only llama.cpp takes `json_schema` (see ProviderToolChatRequest.jsonSchema).
    const constrained = !!this.llamaCpp && !!request.jsonSchema;
    const limit = await this.limitField(request);
    const res = await this.reach(() => this.keyed(`${this.baseUrl}/chat/completions`, {
      method: "POST",
      headers: this.chatHeaders(request.messages),
      signal,
      body: JSON.stringify({
        model: request.providerModelId,
        messages: toOpenAIMessages(withNoThink(request.messages, request.providerModelId, request.thinking, !!this.llamaCpp)),
        ...(request.tools.length > 0 && !constrained
          ? {
              tools: stableTools(request.tools).map((t) => ({
                type: "function",
                function: { name: t.name, description: t.description, parameters: t.inputSchema },
              })),
            }
          : {}),
        ...(constrained ? { json_schema: request.jsonSchema!.schema } : {}),
        ...(this.llamaCpp && request.thinkingBudget ? { thinking_budget_tokens: request.thinkingBudget } : {}),
        temperature: request.temperature,
        ...(request.topP !== undefined ? { top_p: request.topP } : {}),
        ...(request.topK !== undefined ? { top_k: request.topK } : {}),
        ...(request.minP !== undefined ? { min_p: request.minP } : {}),
        ...(request.presencePenalty !== undefined ? { presence_penalty: request.presencePenalty } : {}),
        ...(request.stop?.length ? { stop: request.stop } : {}),
        ...(request.logitBias?.length ? { logit_bias: request.logitBias } : {}),
        ...limit,
        stream: true,
        stream_options: { include_usage: true },
        ...(this.llamaCpp ? llamaCppFields(request.slotKind, this.llamaCpp.slots?.() ?? 0, this.llamaCpp.parallelChats?.() ?? 1) : {}),
        ...thinkingFields(request.thinking, !!this.llamaCpp),
      }),
    }), signal);
    if (!res.body) throw new Error("Empty response body");

    let text = "";
    const calls = new Map<number, { id: string; name: string; args: string }>();
    let usage: ProviderToolChatResult["usage"];
    // The server stopped at max_tokens (finish_reason "length"): the answer or a tool call in it is cut off.
    let truncated = false;
    // Thinking the model did (kept out of the answer); only used to tell "cut off while thinking" from "cut off".
    let thought = false;
    // The thinking itself, kept (up to MAX_KEPT_REASONING) only to find a tool call a model wrote inside it.
    let reasoning = "";
    const keep = (part: string | null | undefined) => {
      if (part && reasoning.length < MAX_KEPT_REASONING) reasoning += part;
    };
    const split = new ThinkSplitter();
    // Set by the answer's end mark (a finish_reason or [DONE]): without one the stream was cut.
    let ended = false;
    for await (const data of readSSE(await streamBody(res, this.name))) {
      if (data === "[DONE]") {
        ended = true;
        break;
      }
      const chunk = JSON.parse(data) as UsageReport & {
        choices?: Array<{
          delta?: StreamDelta & {
            tool_calls?: Array<{ index?: number; id?: string; function?: { name?: string; arguments?: string } }>;
          };
          finish_reason?: string | null;
        }>;
        error?: { message?: string };
      };
      if (chunk.error) throw new Error(chunk.error.message ?? "Model server error");
      const delta = chunk.choices?.[0]?.delta;
      if (chunk.choices?.[0]?.finish_reason === "length") truncated = true;
      if (chunk.choices?.[0]?.finish_reason) ended = true;
      if (delta?.reasoning_content || delta?.reasoning) {
        thought = true;
        keep(delta.reasoning_content ?? delta.reasoning);
      }
      if (delta?.content) {
        const part = split.push(delta.content);
        if (part.reasoning) {
          thought = true;
          keep(part.reasoning);
        }
        if (part.text) {
          text += part.text;
          if (!constrained) onText?.(part.text);
        }
      }
      for (const tc of delta?.tool_calls ?? []) {
        const index = tc.index ?? calls.size;
        const entry = calls.get(index) ?? { id: "", name: "", args: "" };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name) entry.name += tc.function.name;
        if (tc.function?.arguments) entry.args += tc.function.arguments;
        calls.set(index, entry);
      }
      usage = readUsage(chunk, usage);
    }
    if (!ended) throw new Error(`${this.name} did not complete the request (the answer stream ended early).`);
    const rest = split.flush();
    if (rest.reasoning) {
      thought = true;
      keep(rest.reasoning);
    }
    if (rest.text) {
      text += rest.text;
      onText?.(rest.text);
    }
    // Cut off while still thinking: no answer and no call came out, so say why instead of ending the turn empty.
    if (truncated && thought && !text.trim() && ![...calls.values()].some((c) => c.name)) throw new Error(THINKING_BUDGET_MESSAGE);
    // A schema-constrained turn (a retry after broken JSON): the whole answer is the arguments of the named tool.
    // A cloud server that read from its prompt cache keeps it about 5 minutes after the last use (OpenAI and most
    // OpenAI-style clouds); the chat warns before it runs out. A local engine's cache has no time limit.
    if (usage && this.location === "cloud" && (usage.cachedTokens ?? 0) > 0) usage = { ...usage, cacheTtlMs: CLOUD_CACHE_TTL_MS };
    if (constrained) return { text: "", toolCalls: [{ id: newToolCallId(), name: request.jsonSchema!.name, arguments: parseToolArguments(text) }], ...(truncated ? { truncated } : {}), ...(usage ? { usage } : {}) };
    const toolCalls: ToolCall[] = [...calls.entries()]
      .sort(([a], [b]) => a - b)
      .filter(([, c]) => c.name)
      .map(([, c]) => ({ id: c.id || newToolCallId(), name: c.name, arguments: parseToolArguments(c.args) }));
    // A local model that wrote its call as text (Qwen3-Coder XML, Hermes JSON): run it rather than ending the turn.
    if (!toolCalls.length && request.tools?.length) {
      const found = textToolCalls(text);
      if (found.calls.length) return { text: found.text, toolCalls: found.calls, ...(truncated ? { truncated } : {}), ...(usage ? { usage } : {}) };
      // Nothing visible at all, but the call was written inside the thinking (seen with Qwen 3.6 on llama.cpp: 81
      // tokens out, no answer, no call, and the chat stopped silently): run that call. Only when the turn would
      // otherwise be empty, so planning text in a normal answer's thinking never turns into a call.
      if (!text.trim() && reasoning) {
        const inThinking = textToolCalls(reasoning);
        if (inThinking.calls.length) return { text: "", toolCalls: inThinking.calls, ...(truncated ? { truncated } : {}), ...(usage ? { usage } : {}) };
      }
    }
    return { text, toolCalls, ...(truncated ? { truncated } : {}), ...(usage ? { usage } : {}) };
  }
}

/**
 * The event stream of a chat answer. Some servers answer 200 with plain JSON instead: a whole answer is passed on as one
 * chunk, anything else (an error object) is thrown with the server's own words, so a limit or a refusal is not read as
 * an empty answer.
 *
 * @param res - The answer, with a body.
 * @param name - The connection's name, for the error.
 */
async function streamBody(res: Response, name: string): Promise<ReadableStream<Uint8Array>> {
  if (!/\bjson\b/i.test(res.headers.get("content-type") ?? "")) return res.body!;
  const raw = await res.text();
  // A stream sent with the wrong content type.
  if (/^\s*(data|event|id):|^\s*:/.test(raw)) return new Response(raw).body!;
  let body: { choices?: Array<{ message?: unknown; finish_reason?: string | null }>; usage?: unknown; error?: unknown } | undefined;
  try {
    body = JSON.parse(raw) as typeof body;
  } catch {
    body = undefined;
  }
  const choice = body?.choices?.[0];
  if (choice?.message) return new Response(`data: ${JSON.stringify({ ...body, choices: [{ delta: choice.message, finish_reason: choice.finish_reason ?? "stop" }] })}\n\n`).body!;
  throw new Error(`${name} answered without a stream: ${raw.replace(/\s+/g, " ").slice(0, 300)}`);
}

/** What a streamed chunk's `delta` can carry: the answer, and llama-server's (or another server's) thinking. */
interface StreamDelta {
  content?: string | null;
  /** llama-server's `reasoning_content` (default `--reasoning-format deepseek`). */
  reasoning_content?: string | null;
  /** The same under the name some other OpenAI-style servers use. */
  reasoning?: string | null;
}

/** The most thinking kept per answer to look for a tool call in it (characters; the rest is only counted). */
const MAX_KEPT_REASONING = 32_000;

/** Limits each service's list stated, by address and model: kept when a later list cannot be read. */
const knownLimits = new Map<string, ModelLimits>();
/** When each address's list was last asked for. */
const listTried = new Map<string, number>();
/** How long before a chat asks a service's list again. */
const LIST_AGAIN_MS = 6 * 60 * 60_000;

/** A listed model's details: who owns it and its limits. */
function detailsOf(ownedBy: string | undefined, limits: ModelLimits | undefined): { details?: Record<string, string | number> } {
  const details = { ...(ownedBy ? { ownedBy } : {}), ...(limits?.context ? { contextLength: limits.context } : {}), ...(limits?.output ? { maxOutputTokens: limits.output } : {}) };
  return Object.keys(details).length ? { details } : {};
}

/** Whether a request can be sent again with less reasoning. */
function mayThinkLess(level: ThinkingLevel | undefined): boolean {
  return level !== "low" && level !== "off";
}

/** Shown when a thinking model spent its whole token budget thinking and wrote no answer. */
export const THINKING_BUDGET_MESSAGE = "The model used all its tokens thinking and wrote no answer. Lower the reasoning effort for this model, or raise the token limit.";

/**
 * The request body to try again when a server refused `reasoning_effort`.
 *
 * @param error - The failed request.
 * @param body - Its JSON body.
 * @returns The body without the field, or undefined when that was not the refusal.
 */
function withoutEffort(error: unknown, body: RequestInit["body"]): string | undefined {
  const e = error as Partial<HttpError> & { message?: string };
  if ((e.status !== 400 && e.status !== 422) || typeof body !== "string" || !/reasoning[_ .]?effort/i.test(e.message ?? "")) return undefined;
  const { reasoning_effort, ...rest } = JSON.parse(body) as Record<string, unknown>;
  return reasoning_effort === undefined ? undefined : JSON.stringify(rest);
}

/**
 * For llama.cpp's Nemotron models (also the DictaLM 3.0 Nemotron builds), thinking is switched by a `/no_think`
 * line in the system prompt (the template has no `enable_thinking` flag to rely on), so it is added when thinking is off.
 *
 * @param messages - The conversation.
 * @param model - The provider's model id.
 * @param thinking - The requested thinking level.
 * @param llamaCpp - Whether the server is llama.cpp's.
 * @returns The messages, with `/no_think` prepended to the system message (or added as one) when it applies.
 */
export function withNoThink<M extends { role: string; content: string }>(messages: M[], model: string, thinking: ThinkingLevel | undefined, llamaCpp: boolean): M[] {
  if (!llamaCpp || thinking !== "off" || !/nemotron/i.test(model)) return messages;
  const i = messages.findIndex((m) => m.role === "system");
  if (i < 0) return [{ role: "system", content: "/no_think" } as M, ...messages];
  if (messages[i]!.content.trimStart().startsWith("/no_think")) return messages;
  return messages.map((m, j) => (j === i ? { ...m, content: `/no_think\n${m.content}` } : m));
}

/**
 * Converts provider-neutral messages to the OpenAI chat format.
 *
 * @param messages - Agent messages.
 * @returns Messages for `/chat/completions`.
 */
export function toOpenAIMessages(messages: AgentMessage[]): Array<Record<string, unknown>> {
  return messages.flatMap((m): Array<Record<string, unknown>> => {
    const pictures = (m.images ?? []).map((img) => ({ type: "image_url", image_url: { url: `data:${img.mimeType};base64,${img.data}` } }));
    // Tool messages can only hold text in the OpenAI format, so their pictures follow as a user message.
    if (m.role === "tool") {
      const tool = { role: "tool", tool_call_id: m.toolCallId, content: m.content };
      return pictures.length ? [tool, { role: "user", content: [{ type: "text", text: `(The picture from ${m.toolName ?? "the tool"}.)` }, ...pictures] }] : [tool];
    }
    if (pictures.length && m.role === "user") return [{ role: "user", content: [{ type: "text", text: m.content }, ...pictures] }];
    if (m.role === "assistant" && m.toolCalls?.length) {
      return [{
        role: "assistant",
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        })),
      }];
    }
    return [{ role: m.role, content: m.content }];
  });
}

/**
 * An id for a tool call the server sent without one. Unique in the conversation (`call_0` came back every turn and
 * clashed) and 9 letters and digits, the strictest form servers ask for (Mistral-style backends refused `call_0` with
 * "messages[2].tool_call_id: invalid value", 25.11).
 *
 * @returns The id.
 */
export function newToolCallId(): string {
  const abc = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  return Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => abc[b % abc.length]).join("");
}

/** The slot each agent kind keeps on llama.cpp's server, so one kind's prompt never pushes out another's cache. */
const SLOT_OF: Record<SlotKind, number> = { main: 0, helper: 1, other: 2 };

/**
 * The extra request fields for llama.cpp's server: always `cache_prompt` (reuse the cached part of the prompt),
 * and `id_slot` (the kind's own slot) only when the server has a slot for every kind; with fewer slots llama.cpp
 * picks the slot itself (pinning there would name a slot that does not exist). The main chat is pinned only while
 * one chat at a time is allowed: with several chats at once, pinning them all to one slot would make them wait for
 * each other, so llama.cpp picks (it prefers the idle slot whose cached prompt matches best).
 *
 * @param kind - Who asks (unset: `other`).
 * @param slots - How many slots the running server has (0 when unknown).
 * @param parallelChats - How many chats the setting lets the engine answer at once (default 1).
 * @returns The fields to add to the request body.
 */
export function llamaCppFields(kind: SlotKind | undefined, slots: number, parallelChats = 1): { cache_prompt: true; id_slot?: number } {
  const k = kind ?? "other";
  const pin = slots >= Object.keys(SLOT_OF).length && (k !== "main" || parallelChats <= 1);
  return { cache_prompt: true, ...(pin ? { id_slot: SLOT_OF[k] } : {}) };
}

/** The usage parts of an OpenAI-style answer or stream chunk, with llama.cpp's own `timings`. */
export interface UsageReport {
  usage?: { prompt_tokens?: number; completion_tokens?: number; prompt_tokens_details?: { cached_tokens?: number } | null } | null;
  /** llama.cpp: `cache_n` prompt tokens came from the cache, `prompt_n` were read now, `predicted_n` were written. */
  timings?: { cache_n?: number; prompt_n?: number; predicted_n?: number } | null;
}

/**
 * Reads token counts from one answer (non-streaming) or one stream chunk, keeping what earlier chunks reported.
 * llama.cpp sends `timings` on its last chunk(s), possibly apart from `usage`; its cached count is `cache_n`, and
 * the whole prompt is `cache_n + prompt_n` when `usage` is missing. OpenAI-style servers report
 * `usage.prompt_tokens_details.cached_tokens`.
 *
 * @param chunk - The parsed answer or chunk.
 * @param prev - What earlier chunks reported.
 * @returns The usage so far, or `undefined` while nothing was reported.
 */
export function readUsage(chunk: UsageReport, prev?: ProviderUsage): ProviderUsage | undefined {
  const u = chunk.usage;
  const t = chunk.timings;
  if (!u && !t) return prev;
  const out: ProviderUsage = { ...prev };
  if (u?.prompt_tokens !== undefined) out.inputTokens = u.prompt_tokens;
  if (u?.completion_tokens !== undefined) out.outputTokens = u.completion_tokens;
  const cached = u?.prompt_tokens_details?.cached_tokens;
  if (typeof cached === "number") out.cachedTokens = cached;
  if (t) {
    if (typeof t.cache_n === "number") out.cachedTokens = t.cache_n;
    if (out.inputTokens === undefined && typeof t.prompt_n === "number") out.inputTokens = t.prompt_n + (t.cache_n ?? 0);
    if (out.outputTokens === undefined && typeof t.predicted_n === "number") out.outputTokens = t.predicted_n;
  }
  return out;
}

/** How long a cloud OpenAI-style server keeps a prompt cache after its last use (OpenAI: 5-10 minutes; the short end). */
export const CLOUD_CACHE_TTL_MS = 5 * 60_000;

/** Factory for {@link OpenAICompatibleProvider}. */
export const openAICompatibleFactory: ProviderFactory = {
  type: "openai-compatible",
  displayName: "OpenAI-compatible server or API",
  categories: ["chat", "embedding"],
  create: (config) => new OpenAICompatibleProvider(config),
};

/** The host of a URL, or "" when it does not parse. */
/**
 * The page behind one of Google's grounding redirect links (its `location`, without following it further), so a
 * report's Sources list shows the real address; any other address, or a failed lookup, is kept as it is.
 *
 * @param url - The link.
 * @param signal - Stops it.
 */
async function unwrapRedirect(url: string, signal?: AbortSignal): Promise<string> {
  if (hostOf(url) !== GROUNDING_REDIRECT_HOST) return url;
  try {
    const res = await fetch(url, { method: "HEAD", redirect: "manual", signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : AbortSignal.timeout(5000) });
    const to = res.headers.get("location") ?? "";
    return /^https?:\/\//i.test(to) ? to : url;
  } catch {
    return url;
  }
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return "";
  }
}

/**
 * A stable id for one conversation: FNV-1a (64-bit, as two 32-bit halves) over the role and text of its first two
 * messages. Not a secret and not reversible to the text in practice; only used so the provider can keep one cache.
 * @param messages - The conversation as sent.
 * @returns `kesher-` and 16 hex digits.
 */
export function conversationKey(messages: ReadonlyArray<{ role?: unknown; content?: unknown }>): string {
  const head = messages.slice(0, 2).map((m) => `${String(m.role ?? "")}:${typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? "")}`).join("\n");
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < head.length; i++) {
    const c = head.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x01000193) >>> 0;
  }
  return `kesher-${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

/** The user's own tailnet (`tail1234.ts.net`), set from Settings › Privacy; empty: none, no `*.ts.net` name is own. */
let ownTailnet = "";

/**
 * Sets the user's own Tailscale network name, which {@link isOwnNetworkUrl} trusts by default (the server calls this
 * when the config loads and when the setting changes).
 *
 * @param name - The tailnet name in any form {@link parseTailnet} reads; empty or invalid clears it.
 */
export function setOwnTailnet(name: string | undefined): void {
  ownTailnet = parseTailnet(name ?? "") ?? "";
}

/** The tailnet name set by {@link setOwnTailnet} (normalised, or empty). */
export function getOwnTailnet(): string {
  return ownTailnet;
}

/**
 * Whether a provider address is on this computer or the user's own network (localhost, private IPv4 ranges, Tailscale's
 * 100.64/10, .local / .lan names, a machine in the user's own tailnet, IPv6 loopback and private), as opposed to a
 * service on the internet. Any other `*.ts.net` name is someone else's tailnet (or a public Funnel), so it is the cloud.
 *
 * @param url - The provider's base URL.
 * @param tailnet - The user's tailnet (normalised, see `parseTailnet`); defaults to the one set by {@link setOwnTailnet}.
 * @returns True for the user's own machines; false for the internet or a bad URL.
 */
export function isOwnNetworkUrl(url: string, tailnet: string = ownTailnet): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || host === "::1" || /\.(local|lan|home|internal)$/.test(host) || inTailnet(host, tailnet) || (!host.includes(".") && !host.includes(":"))) return true;
  const m = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(host);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  return /^f[cd][0-9a-f]{2}:/.test(host) || host.startsWith("fe80:");
}
