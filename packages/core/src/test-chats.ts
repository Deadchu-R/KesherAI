/**
 * Test chats (Roee, 29.11): chats that KesherAI's chat checks, Claude or the user open to try something carry a
 * `test` mark. The sidebar keeps them in their own closed "Tests" section, `GET /api/conversations?test=1` lists
 * them, and `POST /api/conversations/cleanup-tests` removes the old ones. Only marked chats are ever removed, and a
 * pinned test chat is kept.
 */

/** The title prefix of a chat check's chat ("בדיקה: <check name>"). */
export const TEST_CHAT_PREFIX = "בדיקה: ";

/** By default the cleanup removes test chats older than this many hours. */
export const TEST_CLEANUP_HOURS = 12;

/** The most hours the cleanup accepts (a year): larger numbers are an error, not "keep everything". */
const MAX_HOURS = 24 * 365;

/** What the cleanup needs of a chat summary. */
type Chat = { id: string; createdAt: string; test?: boolean; pinned?: boolean };

/**
 * A chat check's chat title.
 *
 * @param name - The check's name (its Hebrew name).
 * @returns "בדיקה: <name>".
 */
export function testChatTitle(name: string): string {
  return `${TEST_CHAT_PREFIX}${name}`;
}

/**
 * Reads the cleanup's `olderThanHours`.
 *
 * @param v - The body's value: unset for the default, else a number from 0 (every test chat) to a year.
 * @returns The hours, or `undefined` when the value is not a valid number of hours.
 */
export function cleanupHours(v: unknown): number | undefined {
  if (v === undefined || v === null) return TEST_CLEANUP_HOURS;
  if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > MAX_HOURS) return undefined;
  return v;
}

/**
 * Which chats the test cleanup removes: test chats, not pinned, created at least `olderThanHours` ago.
 * A chat with an unreadable creation time is kept.
 *
 * @param chats - Every chat summary.
 * @param olderThanHours - The age in hours (0: every unpinned test chat).
 * @param now - The time now (ms), for tests.
 * @returns The ids to remove.
 */
export function testChatsToClean(chats: readonly Chat[], olderThanHours: number, now = Date.now()): string[] {
  const before = now - olderThanHours * 3600_000;
  return chats
    .filter((c) => {
      if (c.test !== true || c.pinned === true) return false;
      const at = Date.parse(c.createdAt);
      return Number.isFinite(at) && at <= before;
    })
    .map((c) => c.id);
}
