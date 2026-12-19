/**
 * The slot arbiter for llama.cpp's server (CH-8, docs/research/SYNTHESIS-2026-11-22.md): the lead (the chat's main
 * model) always keeps slot 0, and helpers lease slots 1..N-1 one each, so two helpers and the chat run side by side
 * without pushing each other's cached prompt out and without a reload. A helper gets no slot (llama.cpp then picks
 * one itself, as before) when the server has no spare slot, while a heavy job holds or is refused by the
 * {@link HeavyGate} (low memory), or when the graphics card has too little free memory for one more helper.
 *
 * Requests pass the leased slot as `idSlot` (providers' `llamaCppFields` turns it into `id_slot`).
 */
import type { HeavyLabel, HeavyStatus } from "./heavy-gate.js";

/** The lead's slot (the chat's main model); never leased. */
export const LEAD_SLOT = 0;

/** Free graphics memory (MiB) one more helper needs by default: its compute buffers and the prompt it adds. */
export const HELPER_VRAM_MIB = 1024;

/** Why a helper got no slot of its own, in both languages. */
export const NO_SLOT: Record<"slots" | "heavy" | "vram", HeavyLabel> = {
  slots: { en: "No free slot for another helper", he: "אין משבצת פנויה לעוזר נוסף" },
  heavy: { en: "A heavy job is using the computer", he: "עבודה כבדה רצה במחשב" },
  vram: { en: "The graphics card is low on memory", he: "לכרטיס המסך חסר זיכרון" },
};

/** What the arbiter reads. */
export interface SlotArbiterOpts {
  /** How many slots the running server has (0 when none runs). */
  slots: () => number;
  /** Free graphics memory now in MiB (undefined when unknown: not checked). */
  freeVramMiB?: () => number | undefined;
  /** Free graphics memory one more helper needs (default {@link HELPER_VRAM_MIB}). */
  helperVramMiB?: number;
  /** The heavy-job gate (only its status is read). */
  gate?: { status(): HeavyStatus };
}

/** Leases llama.cpp slots 1..N-1 to helpers; slot 0 stays the lead's. */
export class SlotArbiter {
  private readonly leased = new Set<number>();
  private refused?: HeavyLabel;

  /** @param opts - What the arbiter reads (see {@link SlotArbiterOpts}). */
  constructor(private readonly opts: SlotArbiterOpts) {}

  /**
   * Leases a free helper slot.
   *
   * @returns The slot (1..N-1), or undefined when none may be given now ({@link whyNot} says why).
   */
  lease(): number | undefined {
    this.refused = this.check();
    if (this.refused) return undefined;
    const slots = this.opts.slots();
    for (let slot = LEAD_SLOT + 1; slot < slots; slot++) {
      if (this.leased.has(slot)) continue;
      this.leased.add(slot);
      return slot;
    }
    this.refused = NO_SLOT.slots;
    return undefined;
  }

  /**
   * Gives a leased slot back (nothing happens for a slot that was not leased).
   *
   * @param slot - The slot from {@link lease}.
   */
  release(slot: number | undefined): void {
    if (slot !== undefined) this.leased.delete(slot);
  }

  /**
   * Runs a helper's work with a leased slot, and gives the slot back when it settles.
   *
   * @param job - The work; gets the slot, or undefined when none was free (then llama.cpp picks).
   * @returns What `job` returns.
   */
  async withSlot<T>(job: (slot: number | undefined) => Promise<T> | T): Promise<T> {
    const slot = this.lease();
    try {
      return await job(slot);
    } finally {
      this.release(slot);
    }
  }

  /** @returns The slots leased now, lowest first. */
  leasedSlots(): number[] {
    return [...this.leased].sort((a, b) => a - b);
  }

  /** @returns Why the last {@link lease} gave no slot, or undefined when it gave one. */
  whyNot(): HeavyLabel | undefined {
    return this.refused;
  }

  /** Forgets every lease (the server was stopped or restarted with other slots). */
  reset(): void {
    this.leased.clear();
    this.refused = undefined;
  }

  /** The reason no new lease may be given now, or undefined. */
  private check(): HeavyLabel | undefined {
    if (this.opts.slots() <= LEAD_SLOT + 1) return NO_SLOT.slots;
    const gate = this.opts.gate?.status();
    if (gate?.lowMemory || gate?.running) return NO_SLOT.heavy;
    const free = this.opts.freeVramMiB?.();
    if (free !== undefined && free < (this.opts.helperVramMiB ?? HELPER_VRAM_MIB)) return NO_SLOT.vram;
    return undefined;
  }
}
