/**
 * Running the model test (model-harness.ts) on the loaded engine, from Models > "Test this model": the call into the
 * engine (a streamed chat completion, so the first visible token is timed), the video-memory reader for the spill check,
 * and a small job keeper so a 1-2 minute run does not hold one HTTP request open (the phone over remote would time out):
 * the page starts it, then asks for the state every few seconds.
 */
import { parseSmi, realSmi } from "./gpu-guard.js";
import { runHarness, type HarnessChat, type HarnessResult } from "./model-harness.js";

/**
 * The text deltas of one chunk of a server-sent-events stream (OpenAI style: `data: {json}` lines, `data: [DONE]` last).
 * Returns the unfinished tail of the buffer so a line cut between two network reads is completed by the next read.
 *
 * @param buffer - Everything received and not yet consumed.
 * @returns The visible text deltas found, the usage if the stream carried it, and the rest of the buffer.
 */
export function readSse(buffer: string): { texts: string[]; usage?: { prompt?: number; completion?: number }; rest: string } {
  const lines = buffer.split("\n");
  const rest = lines.pop() ?? "";
  const texts: string[] = [];
  let usage: { prompt?: number; completion?: number } | undefined;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    try {
      const j = JSON.parse(data) as { choices?: Array<{ delta?: { content?: string | null } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } };
      const t = j.choices?.[0]?.delta?.content;
      if (t) texts.push(t);
      if (j.usage) usage = { ...(j.usage.prompt_tokens !== undefined ? { prompt: j.usage.prompt_tokens } : {}), ...(j.usage.completion_tokens !== undefined ? { completion: j.usage.completion_tokens } : {}) };
    } catch { /* a keep-alive or partial line */ }
  }
  return { texts, ...(usage ? { usage } : {}), rest };
}

/**
 * The harness's chat call, against the engine's OpenAI-style endpoint. Thinking is off (the test measures answers),
 * the cache is off (a repeated prompt must cost the same), and every call has a time limit.
 *
 * @param baseUrl - The engine's `/v1` address.
 * @param apiKey - Its key.
 * @param signal - Stops the run.
 * @param timeoutMs - Limit per call (default 180 s: a 32K prompt on a slow card takes a while).
 * @returns A {@link HarnessChat}.
 */
export function engineHarnessChat(baseUrl: string, apiKey: string, signal?: AbortSignal, timeoutMs = 180_000): HarnessChat {
  return async (req, onFirstVisible) => {
    const messages = [...(req.system ? [{ role: "system", content: req.system }] : []), { role: "user", content: req.prompt }];
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ messages, max_tokens: req.maxTokens, temperature: req.temperature, seed: req.seed, stream: true, stream_options: { include_usage: true }, cache_prompt: false, chat_template_kwargs: { enable_thinking: false } }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok || !res.body) throw new Error(`The engine answered ${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buffer = "";
    let text = "";
    let first = false;
    let usage: { prompt?: number; completion?: number } | undefined;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += dec.decode(value, { stream: true });
      const got = readSse(buffer);
      buffer = got.rest;
      if (got.usage) usage = got.usage;
      for (const t of got.texts) {
        if (!first) { first = true; onFirstVisible(); }
        text += t;
      }
    }
    return { text, ...(usage?.prompt !== undefined ? { promptTokens: usage.prompt } : {}), ...(usage?.completion !== undefined ? { outputTokens: usage.completion } : {}) };
  };
}

/**
 * Reads the most used video memory over all cards (GB), or undefined when there is no NVIDIA reader (the spill check
 * then stays out of the result instead of failing).
 *
 * @returns GB used, or undefined.
 */
export async function readVramUsedGb(): Promise<{ usedGb: number; totalGb: number } | undefined> {
  try {
    const cards = parseSmi(await realSmi());
    if (!cards.length) return undefined;
    const top = cards.reduce((a, b) => (b.memUsed > a.memUsed ? b : a));
    return { usedGb: top.memUsed / 1024 ** 3, totalGb: top.memTotal / 1024 ** 3 };
  } catch {
    return undefined;
  }
}

/** The state of the test for one model file. */
export type HarnessState = { state: "idle" } | { state: "running"; since: number } | { state: "done"; at: number; result: HarnessResult } | { state: "error"; at: number; error: string };

/** Keeps the test runs: one at a time, the last outcome per model file (memory only, gone with the app). */
export class HarnessJobs {
  private readonly states = new Map<string, HarnessState>();
  private active: string | undefined;

  /**
   * @param name - The model file name (the key).
   * @returns Its state.
   */
  get(name: string): HarnessState {
    return this.states.get(name) ?? { state: "idle" };
  }

  /** True while any test runs (only one runs at a time: it loads the whole machine). */
  get busy(): boolean {
    return this.active !== undefined;
  }

  /**
   * Starts a run in the background.
   *
   * @param name - The model file name.
   * @param work - The run; its result or error becomes the state.
   * @returns False when another test is already running (nothing started).
   */
  start(name: string, work: () => Promise<HarnessResult>): boolean {
    if (this.active) return false;
    this.active = name;
    this.states.set(name, { state: "running", since: Date.now() });
    void work().then(
      (result) => this.states.set(name, { state: "done", at: Date.now(), result }),
      (e: unknown) => this.states.set(name, { state: "error", at: Date.now(), error: e instanceof Error ? e.message : String(e) }),
    ).finally(() => { this.active = undefined; });
    return true;
  }
}

/** Convenience: the whole test on the engine. */
export function runOnEngine(model: string, baseUrl: string, apiKey: string, signal?: AbortSignal): Promise<HarnessResult> {
  return (async () => {
    const total = (await readVramUsedGb())?.totalGb;
    const reader = async () => (await readVramUsedGb())?.usedGb;
    // The limit scales with the card: 95% of its memory (22.8 GB on a 24 GB card), never above the 24 GB research figure.
    const limit = total ? Math.round(total * 0.95 * 10) / 10 : undefined;
    return runHarness(model, engineHarnessChat(baseUrl, apiKey, signal), undefined, total ? reader : undefined, limit);
  })();
}
