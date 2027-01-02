/**
 * What the hosted chats' models need of the app (hosted-turns.ts): the connections' keys, handed to kesherd while it
 * holds the chat turns, with or without the task engine (RUST_DECISIONS 2, KS2.1; kesherd's `model_hosts/app_keys.rs`),
 * and which connections kesherd can ask at all.
 */
import type { BusinessPolicy } from "./business.js";
import type { KesherConfig } from "./config.js";
import type { HandedKey } from "./kesherd-keys.js";

/** How often kesherd hears from the app; it drops the keys after 10 s of silence (`host_link.rs`). */
const BEAT_MS = 3000;

/** One `POST /v1/turn-keys`; whether kesherd took it. */
export type SendTurnKeys = (body: Record<string, unknown>) => Promise<boolean>;

/** Hands the keys over and keeps them alive while the app runs. */
export class TurnKeys {
  private timer: NodeJS.Timeout | undefined;
  /** kesherd took the last exchange: only then is the next one given the keys. */
  private taken = false;

  /**
   * @param keys - The connections' keys now.
   * @param send - The request to kesherd.
   * @param beatMs - The wait between two exchanges (tests).
   */
  constructor(
    private readonly keys: () => HandedKey[],
    private readonly send: SendTurnKeys,
    private readonly beatMs: number = BEAT_MS,
  ) {}

  /** Hands the keys over; call only once kesherd said it holds the turns. */
  async start(): Promise<void> {
    clearInterval(this.timer);
    this.taken = await this.send({ hello: true, keys: this.keys() });
    this.timer = setInterval(() => void this.beat(), this.beatMs);
    this.timer.unref();
  }

  /** The keys as they are now, before a call that lets a run go on. */
  async beat(): Promise<void> {
    if (this.timer) this.taken = await this.send(this.taken ? { keys: this.keys() } : {});
  }

  /** Takes the keys back. */
  async stop(): Promise<void> {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
    await this.send({ bye: true });
  }
}

/**
 * Why kesherd cannot ask the model's connection (`model_hosts/choice.rs`, and the gate of models on this computer it
 * does not have), or business mode turns it off; undefined when it can.
 */
export function whyNotAskable(modelId: string, providers: KesherConfig["providers"], business: BusinessPolicy): string | undefined {
  const id = modelId.slice(0, modelId.indexOf("/"));
  const p = providers.find((x) => x.id === id);
  if (business.enabled && !business.allowed.includes(id)) return "Your organisation's business mode turns this connection off.";
  const options = p?.options as { headers?: unknown; llamaCpp?: unknown } | undefined;
  const askable = p && (p.type === "anthropic" || (p.type === "openai-compatible" && p.location !== "local"));
  return askable && options?.headers === undefined && options?.llamaCpp === undefined ? undefined : "The new engine cannot ask this model's connection.";
}
