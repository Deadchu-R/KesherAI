/**
 * `nvidia-smi` readings from kesherd when it gives one (kesherd-sensors.ts), so that the app does not start the program
 * itself every few seconds. Only the four argument lists kesherd knows (`port/smi.rs`); undefined means "run it".
 */

/** The argument lists by kesherd's names. */
export const SMI_QUERIES = {
  cards: ["--query-gpu=index,name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw,power.limit", "--format=csv,noheader,nounits"],
  pmon: ["pmon", "-c", "1", "-s", "um"],
  apps: ["--query-compute-apps=pid,process_name,used_memory", "--format=csv,noheader,nounits"],
  util: ["--query-gpu=utilization.gpu", "--format=csv,noheader,nounits"],
} as const;

/** Asks for one reading; undefined from it means "run nvidia-smi yourself". */
export type SmiSource = (query: keyof typeof SMI_QUERIES) => Promise<string | undefined>;

let source: SmiSource | undefined;

/** Sets (or removes) the source asked first. */
export function setSmiSource(next: SmiSource | undefined): void {
  source = next;
}

/** What `nvidia-smi` with these arguments printed, from the source; undefined when the app must run it. */
export async function smiFromSource(args: readonly string[]): Promise<string | undefined> {
  if (!source) return undefined;
  const line = args.join(" ");
  const query = (Object.keys(SMI_QUERIES) as Array<keyof typeof SMI_QUERIES>).find((q) => SMI_QUERIES[q].join(" ") === line);
  return query ? source(query).catch(() => undefined) : undefined;
}
