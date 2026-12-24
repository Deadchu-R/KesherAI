/**
 * The running-program list of the game watch and the Tasks page: from kesherd when it gives one (Windows, without
 * starting PowerShell; kesherd-sensors.ts), else {@link runningPrograms}.
 */
import { runningPrograms, type RunningProgram } from "./inbox-busy.js";

/** Another way to list the programs; undefined from it means "read them yourself". */
export type ProgramSource = () => Promise<RunningProgram[] | undefined>;

let source: ProgramSource | undefined;

/** Sets (or removes) the source asked first. */
export function setProgramSource(next: ProgramSource | undefined): void {
  source = next;
}

/** The programs running now, as {@link runningPrograms} lists them. */
export async function listPrograms(): Promise<RunningProgram[]> {
  return (await source?.().catch(() => undefined)) ?? runningPrograms();
}
