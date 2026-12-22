/**
 * "Capture Job to KesherAI": the text of a job page the user is looking at, sent on their click from the extension or
 * from KesherAI's own browser. Only job sites are accepted (Drushim, AllJobs, HiBob, LinkedIn); the capture is kept in
 * memory (newest first) for the job-search helper to read. Nothing is captured without the click.
 */

/** Host names (and their subdomains) a job may be captured from. */
export const JOB_SITES = ["drushim.co.il", "alljobs.co.il", "hibob.com", "linkedin.com"] as const;

/** One captured job page. */
export interface JobCapture {
  site: string;
  url: string;
  title: string;
  text: string;
  at: number;
}

const MAX_TEXT = 40_000;
const MAX_KEPT = 50;

/**
 * Which job site an address belongs to.
 *
 * @param url - The page address.
 * @returns The site (one of {@link JOB_SITES}), or undefined when it is not a job site or not an http(s) address.
 */
export function jobSiteOf(url: string): string | undefined {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
  const host = u.hostname.toLowerCase();
  return JOB_SITES.find((s) => host === s || host.endsWith(`.${s}`));
}

/** Job captures in memory, newest first. */
export class JobCaptures {
  private items: JobCapture[] = [];

  /**
   * Keeps one capture (the same address replaces its older capture).
   *
   * @param page - Address, title and page text.
   * @returns The capture, or an error text when the page is not a job site or has no text.
   */
  add(page: { url?: unknown; title?: unknown; text?: unknown }): JobCapture | { error: string } {
    const url = String(page.url ?? "").slice(0, 2000);
    const site = jobSiteOf(url);
    if (!site) return { error: "Jobs can only be captured from Drushim, AllJobs, HiBob and LinkedIn." };
    const text = String(page.text ?? "").trim().slice(0, MAX_TEXT);
    if (!text) return { error: "This page has no text to capture." };
    const cap: JobCapture = { site, url, title: String(page.title ?? "").slice(0, 300), text, at: Date.now() };
    this.items = [cap, ...this.items.filter((c) => c.url !== url)].slice(0, MAX_KEPT);
    return cap;
  }

  /** @returns The captures, newest first. */
  list(): JobCapture[] {
    return [...this.items];
  }
}
