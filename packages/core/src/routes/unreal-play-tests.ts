import { listPlans } from "../play-test.js";
import type { KesherdRead } from "../kesherd-port.js";

/** A kept test as the page lists it. */
export type PlayTestRow = Awaited<ReturnType<typeof listPlans>>[number];

/**
 * The kept gameplay tests of a project (GET /api/unreal/play-tests): kesherd's list when it is on and answers
 * (port/unreal_tests.rs), else the app's own `listPlans`. Anything but a well-formed answer leaves it to the app.
 *
 * @param projectDir - The Unreal project folder.
 * @param kesherd - kesherd's answer of a read, when it is on.
 * @returns The tests, by name.
 */
export async function keptPlayTests(projectDir: string, kesherd?: KesherdRead): Promise<PlayTestRow[]> {
  const text = await kesherd?.(`/api/unreal/play-tests?project=${encodeURIComponent(projectDir)}`);
  if (text !== undefined) {
    try {
      const tests = (JSON.parse(text) as { tests?: unknown }).tests;
      if (Array.isArray(tests)) return tests as PlayTestRow[];
    } catch {
      // Not JSON: the app reads the folder itself.
    }
  }
  return listPlans(projectDir);
}
