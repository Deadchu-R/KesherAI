/**
 * The provider-neutral lead (task r-20261215-86, after r-20261215-85; Roee 15.12: "part of the point is not to depend on
 * any provider for self-work"). KesherAI itself decides who leads: it walks a fallback chain (by default Claude Code,
 * Codex, OpenCode Go, then the local model) and starts the lead on the first provider that can run now. A provider only
 * supplies the model; the steps (assign, merge a green PR, install-when-free, release in sets, HANDOFF / WORK_LIST /
 * NEEDS_ROEE) run through KesherAI's own tools, so none needs a given provider's sign-in. The local model leads only in
 * the local-model hours (23:00–08:00, never while a game runs, none at 08:00). A run that fails right after its start
 * (quota, sign-in, outage) puts that provider out for a while and the next one takes over. Who leads now, and why the
 * lead switched, is kept for the app, the hub and the remote.
 */

/** The providers that can lead. */
export type LeadProviderId = "claude" | "codex" | "opencode" | "local";

/** Every provider that can lead, in the default order. */
export const LEAD_PROVIDERS: readonly LeadProviderId[] = ["claude", "codex", "opencode", "local"];

/** Display names (English; the app adds the Hebrew). */
export const LEAD_PROVIDER_NAMES: Record<LeadProviderId, string> = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode Go", local: "the local model" };

/** One provider as a lead: whether it can run now and how to start it. */
export interface LeadRunner {
  /** Why it cannot lead now (signed out, not installed, no model), or undefined when it can. */
  check: () => Promise<string | undefined>;
  /** Starts the lead with `prompt`; resolves when the run ends, rejects when it fails. */
  run: (prompt: string) => Promise<void>;
}

/**
 * A lead run that stopped because its provider's quota ran out (r-20261215-85): whenever it happens, even hours into
 * the run, the provider is put out and the next one in the chain takes the lead.
 */
export class LeadLimitError extends Error {}

/**
 * The first lines every lead is told, whichever provider runs it (r-20261215-85): read the provider-neutral playbook,
 * use KesherAI's own tools, keep the restrictions of sensitive tasks.
 */
export const LEAD_PREAMBLE =
  "You are KesherAI's lead now. Read docs/LEAD_PLAYBOOK.md first (the lead's role and rules for any provider), then docs/HANDOFF.md and docs/WORK_LIST.md. " +
  "Do every step through KesherAI's own tools and the repository; a sensitive or security task keeps its restrictions whoever leads.";

/**
 * The prompt a lead gets: the {@link LEAD_PREAMBLE}, then what this wake is about (said once even when asked again).
 *
 * @param prompt - What this wake is about (the plan, the resume note).
 */
export function leadPrompt(prompt: string): string {
  return prompt.startsWith(LEAD_PREAMBLE) ? prompt : `${LEAD_PREAMBLE}\n\n${prompt}`;
}

/** A provider passed over, and why. */
export interface LeadSkip {
  id: LeadProviderId;
  why: string;
}

/** A change of lead. */
export interface LeadSwitch {
  /** When (ms). */
  at: number;
  /** The provider that led before, if any. */
  from?: LeadProviderId;
  /** The provider that leads now. */
  to: LeadProviderId;
  /** Why the earlier ones were passed over (one line). */
  why: string;
}

/** What the app, the hub and the remote show. */
export interface LeadChainStatus {
  /** The order tried. */
  chain: LeadProviderId[];
  /** The provider that leads now, since when and why it was picked. */
  current?: { id: LeadProviderId; name: string; since: number; why: string };
  /** Providers put out after a failed start, until when and why. */
  out: Array<{ id: LeadProviderId; until: number; why: string }>;
  /** The last switches, newest last. */
  switches: LeadSwitch[];
}

/** What the chain uses. */
export interface LeadChainDeps {
  /** The providers that are set up on this PC. */
  runners: Partial<Record<LeadProviderId, LeadRunner>>;
  /** The owner's order (`taskInbox.leadChain`); absent or empty: {@link LEAD_PROVIDERS}. */
  chain?: () => readonly LeadProviderId[] | undefined;
  /** The clock (ms). */
  now?: () => number;
  /** True while a game runs (the local model never leads then). */
  game?: () => boolean;
  /** Told on each switch and when no provider can lead. */
  notify?: (text: string) => void;
}

/** A run that fails within this time after its start counts as a provider that cannot lead (quota, sign-in, outage). */
export const LEAD_QUICK_FAIL_MS = 3 * 60_000;
/** How long such a provider stays out before it is tried again. */
export const LEAD_OUT_MS = 60 * 60_000;

/**
 * Why the local model may not lead at `d`, or undefined when it may: only 23:00–08:00 (none at 08:00) and never while a
 * game runs.
 *
 * @param d - The local time.
 * @param game - Whether a game runs now.
 */
export function localLeadBlock(d: Date, game: boolean): string | undefined {
  const h = d.getHours();
  if (!(h >= 23 || h < 8)) return "outside the local-model hours (23:00–08:00)";
  if (game) return "a game is running";
  return undefined;
}

/**
 * The owner's order, cleaned: known ids only, each once; an empty or missing order is the default one.
 *
 * @param raw - The configured order.
 */
export function leadChainOf(raw: readonly string[] | undefined): LeadProviderId[] {
  const out: LeadProviderId[] = [];
  for (const id of raw ?? []) if ((LEAD_PROVIDERS as readonly string[]).includes(id) && !out.includes(id as LeadProviderId)) out.push(id as LeadProviderId);
  return out.length ? out : [...LEAD_PROVIDERS];
}

/**
 * One line for the model, the hub and the remote: who leads now and why, else the last switch.
 *
 * @param s - The chain's status (absent: no chain on this PC).
 */
export function leaderLine(s: LeadChainStatus | undefined): string | undefined {
  if (!s) return undefined;
  const order = `order: ${s.chain.map((id) => LEAD_PROVIDER_NAMES[id]).join(" → ")}`;
  if (!s.current) return s.switches.length ? `Lead: no provider leads now (${order}).` : undefined;
  const why = s.current.why === "first in the chain" ? "" : `; switched because ${s.current.why}`;
  return `Lead: ${s.current.name} since ${new Date(s.current.since).toISOString().slice(11, 16)} UTC${why} (${order}).`;
}

/** The provider-neutral lead: picks the provider, starts it, moves on when it fails, and remembers who leads. */
export class LeadChain {
  private current?: { id: LeadProviderId; since: number; why: string };
  private readonly outs = new Map<LeadProviderId, { until: number; why: string }>();
  private switches: LeadSwitch[] = [];
  private readonly now: () => number;

  /** @param d - The runners, the order, the clock, the game flag and the notice. */
  constructor(private readonly d: LeadChainDeps) {
    this.now = d.now ?? Date.now;
  }

  /** The order tried now. */
  chain(): LeadProviderId[] {
    return leadChainOf(this.d.chain?.());
  }

  /**
   * Why `id` cannot lead now, or undefined when it can.
   *
   * @param id - The provider.
   */
  async block(id: LeadProviderId): Promise<string | undefined> {
    const r = this.d.runners[id];
    if (!r) return "not set up on this PC";
    const out = this.outs.get(id);
    if (out && out.until > this.now()) return out.why;
    if (out) this.outs.delete(id);
    if (id === "local") {
      const b = localLeadBlock(new Date(this.now()), this.d.game?.() ?? false);
      if (b) return b;
    }
    return r.check().catch((e: Error) => String(e?.message ?? e).slice(0, 120) || "check failed");
  }

  /**
   * Puts a provider out for a while (a failed start, a quota or sign-in notice from elsewhere).
   *
   * @param id - The provider.
   * @param why - Why (shown with the switch).
   * @param forMs - How long; default {@link LEAD_OUT_MS}.
   */
  markOut(id: LeadProviderId, why: string, forMs = LEAD_OUT_MS): void {
    this.outs.set(id, { until: this.now() + forMs, why: why.slice(0, 160) });
  }

  /**
   * Starts the lead on the first provider in the chain that can run now. A run that fails within
   * {@link LEAD_QUICK_FAIL_MS} puts its provider out and starts the next one with the same prompt.
   *
   * @param prompt - What the lead is told.
   * @returns The provider that leads now.
   * @throws When no provider in the chain can lead now (the reasons, one per provider).
   */
  async wake(prompt: string): Promise<LeadProviderId> {
    const skipped: LeadSkip[] = [];
    for (const id of this.chain()) {
      const why = await this.block(id);
      if (why) {
        skipped.push({ id, why });
        continue;
      }
      this.take(id, skipped);
      const started = this.now();
      void this.d.runners[id]!.run(leadPrompt(prompt)).catch((e: Error) => {
        const msg = String(e?.message ?? e).slice(0, 160);
        if (this.current?.id !== id) return;
        // Out of quota at any time, or failed right after its start (sign-in, an outage): the next provider takes over.
        if (e instanceof LeadLimitError) this.markOut(id, `out of quota: ${msg}`);
        else if (this.now() - started >= LEAD_QUICK_FAIL_MS) return;
        else this.markOut(id, `failed at start: ${msg}`);
        void this.wake(prompt).catch((err: Error) => this.d.notify?.(`אף ספק לא יכול להוביל עכשיו: ${err.message}`));
      });
      return id;
    }
    const line = skipped.map((s) => `${LEAD_PROVIDER_NAMES[s.id]}: ${s.why}`).join("; ");
    delete this.current;
    throw new Error(`no provider can lead now (${line})`);
  }

  private take(id: LeadProviderId, skipped: readonly LeadSkip[]): void {
    const why = skipped.length ? skipped.map((s) => `${LEAD_PROVIDER_NAMES[s.id]}: ${s.why}`).join("; ") : "first in the chain";
    const from = this.current?.id;
    this.current = { id, since: this.now(), why };
    if (from === id) return;
    this.switches = [...this.switches, { at: this.now(), ...(from ? { from } : {}), to: id, why }].slice(-20);
    if (from || skipped.length) this.d.notify?.(`ההובלה עברה ל-${LEAD_PROVIDER_NAMES[id]} (${why}).`);
  }

  /** Who leads now, who is out and the last switches. */
  status(): LeadChainStatus {
    const now = this.now();
    return {
      chain: this.chain(),
      ...(this.current ? { current: { ...this.current, name: LEAD_PROVIDER_NAMES[this.current.id] } } : {}),
      out: [...this.outs].filter(([, o]) => o.until > now).map(([id, o]) => ({ id, ...o })),
      switches: this.switches.map((s) => ({ ...s })),
    };
  }
}
