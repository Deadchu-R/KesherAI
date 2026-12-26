/** A few downloads at a time: per caller and in all. */
export class DownloadSlots {
  private readonly held = new Map<string, number>();
  private all = 0;

  /**
   * @param each - The most one caller holds at once.
   * @param total - The most all of them hold at once.
   */
  constructor(
    private readonly each: number,
    private readonly total: number,
  ) {}

  /**
   * @param who - The caller.
   * @returns What gives the slot back (calling it again does nothing); undefined when none is free.
   */
  take(who: string): (() => void) | undefined {
    const mine = this.held.get(who) ?? 0;
    if (mine >= this.each || this.all >= this.total) return undefined;
    this.held.set(who, mine + 1);
    this.all++;
    let free = false;
    return () => {
      if (free) return;
      free = true;
      this.all--;
      const left = this.held.get(who)! - 1;
      if (left) this.held.set(who, left);
      else this.held.delete(who);
    };
  }
}
