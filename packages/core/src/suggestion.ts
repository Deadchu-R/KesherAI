/** Per-desktop gate. Only explicitly selected development tools can trigger a suggestion. */
export class SuggestionGate {
  private previous = "";
  private next = 0;

  /** Observe an idle sample, reserving the minute before starting inference, even on failure. */
  observe(app: string, hash: string | undefined, idleSeconds: number, now: number): boolean {
    if (idleSeconds <= 1.5 || !hash || !["unity", "code", "devenv"].includes(app)) return false;
    const changed = !!this.previous && this.previous !== hash;
    this.previous = hash;
    if (!changed || now < this.next) return false;
    this.next = now + 60_000;
    return true;
  }
}
