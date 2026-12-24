/** The pure part of the Figma comments screen: threads, the filter and the links (tested in figma-comments-view.test.ts). */

/** One comment as `/api/figma/comments` gives it. */
export interface Comment {
  id: string;
  message: string;
  author: string;
  createdAt: string;
  resolved: boolean;
  replyTo?: string;
  node?: string;
}

/** A comment with its replies (Figma threads are one level deep). */
export interface Thread extends Comment {
  replies: Comment[];
}

/** Which threads the list shows. */
export type Filter = "open" | "resolved" | "all";

/**
 * The threads of a flat list (oldest first, as the server sends it), newest thread first.
 * A reply whose first comment is not in the list stands on its own.
 *
 * @param list - The comments.
 * @returns The threads.
 */
export function threadsOf(list: readonly Comment[]): Thread[] {
  const byId = new Map<string, Thread>();
  for (const c of list) if (!c.replyTo) byId.set(c.id, { ...c, replies: [] });
  for (const c of list) {
    if (!c.replyTo) continue;
    const root = byId.get(c.replyTo);
    if (root) root.replies.push(c);
    else byId.set(c.id, { ...c, replyTo: undefined, replies: [] });
  }
  return [...byId.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** @returns The threads the filter lets through. */
export function filtered(threads: readonly Thread[], f: Filter): Thread[] {
  return f === "all" ? [...threads] : threads.filter((t) => t.resolved === (f === "resolved"));
}

/**
 * The file's name as its link spells it (Figma's comments answer has none).
 *
 * @param link - A figma.com link.
 * @returns The name with spaces, or "".
 */
export function fileNameOf(link: string): string {
  const m = /figma\.com\/(?:file|design|proto|board)\/[\w-]+\/([^/?#]+)/.exec(link);
  if (!m) return "";
  try {
    return decodeURIComponent(m[1]!).replace(/-/g, " ");
  } catch {
    return m[1]!;
  }
}

/**
 * Where "Open in Figma" goes: only ever a figma.com address, on the comment's frame when it has one.
 *
 * @param link - The pasted link.
 * @param node - The frame a comment is pinned to.
 * @returns The address, or "" when the link is not Figma's.
 */
export function figmaHref(link: string, node?: string): string {
  try {
    const u = new URL(link.trim());
    if (u.protocol !== "https:" || !/^(www\.)?figma\.com$/.test(u.hostname)) return "";
    if (node) u.searchParams.set("node-id", node.replace(":", "-"));
    return u.toString();
  } catch {
    return "";
  }
}
