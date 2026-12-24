import { createHash } from "node:crypto";

/** Tracks which disk snapshot represents a cached travel store. */
export class TravelDiskRead {
  private revision = 0;
  private known: string | undefined = "unloaded";

  /** @returns The disk version the reader may use, or undefined while memory is ahead of disk. */
  version(): string | undefined {
    return this.known;
  }

  /**
   * Remembers the JSON read into the store.
   * @param text - The file contents, or null if the file did not yet exist.
   */
  loaded(text: string | null): void {
    this.known = text === null ? "missing" : createHash("sha256").update(text).digest("hex");
  }

  /** Clears the disk version until the store has a matching snapshot. */
  invalidate(): void {
    this.revision++;
    this.known = undefined;
  }

  /** Invalidates the previous snapshot and returns a callback to mark the current save as persisted. */
  changing(): (text: string) => void {
    this.invalidate();
    const revision = this.revision;
    return (text) => {
      if (revision === this.revision) this.loaded(text);
    };
  }
}

/**
 * Asks for the travel list only while each store still matches its disk snapshot.
 * @param ask - The kesherd GET.
 * @param stores - The snapshot header and version reader of each store.
 * @param fields - Other headers the port needs to build the view.
 */
export async function readTravelList(
  ask: (headers: Record<string, string>) => Promise<string | undefined>,
  stores: ReadonlyArray<readonly [header: string, version: () => string | undefined]>,
  fields: Record<string, string> = {},
): Promise<string | undefined> {
  const headers = { ...fields };
  for (const [header, version] of stores) {
    const current = version();
    if (current === undefined) return undefined;
    headers[header] = current;
  }
  const answer = await ask(headers);
  return stores.every(([header, version]) => headers[header] === version()) ? answer : undefined;
}
