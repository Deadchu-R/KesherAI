/** MCP Apps: the page a tool's view runs in (no browser parts, so it is tested in node). */

/** Domains a view's server asked for in `_meta.ui.csp` (already checked by the server route). */
export interface AppCsp {
  /** `connectDomains`: where the view may `fetch()` / open sockets. */
  connect: string[];
  /** `resourceDomains`: where scripts, styles, images, fonts and media may load from. */
  resource: string[];
  /** `frameDomains`: what the view may show in its own `<iframe>`. */
  frame?: string[];
}

/** One source in a CSP list: only https/wss origins (an optional `*.` and port), nothing that could add a directive. */
const SOURCE = /^(https|wss):\/\/(\*\.)?[\w-]+(\.[\w-]+)*(:\d{1,5})?$/;

/** The domains of one directive, with anything malformed dropped (a second check after the server's). */
const sources = (list: string[] | undefined) => (list ?? []).filter((d) => SOURCE.test(d)).join(" ");

/**
 * The page a view runs in: its HTML with a Content-Security-Policy put first (MCP Apps' default: nothing from outside
 * except the domains the server named for loading, connecting and framing). A `fetch()` or `<iframe>` to any other
 * origin fails with a CSP violation.
 *
 * The policy is put before the view's own markup (not inside its `<head>`), so markup before the head cannot run
 * first; the browser folds the view's own `<html>`/`<head>` into this one.
 *
 * @param html - The view, as the server sent it.
 * @param csp - Domains the server asked for.
 * @param opts - `style`: the host's theme CSS (Claude/MCP tokens), injected right after the policy and before the
 *   view's own markup, so the view inherits dark/light/RTL tokens and can still override them; `dir`: `"rtl"` puts
 *   `dir="rtl"` on `<html>` (the view's own later `<html>` tag cannot take it back).
 */
export function appDocument(html: string, csp: AppCsp, opts: { style?: string; dir?: string } = {}): string {
  const res = sources(csp.resource);
  const frame = sources(csp.frame);
  const policy = [
    "default-src 'none'",
    `script-src 'self' 'unsafe-inline' ${res}`.trim(),
    `style-src 'self' 'unsafe-inline' ${res}`.trim(),
    `connect-src 'self' ${sources(csp.connect)}`.trim(),
    `img-src 'self' data: ${res}`.trim(),
    `font-src 'self' ${res}`.trim(),
    `media-src 'self' data: ${res}`.trim(),
    frame ? `frame-src ${frame}` : "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ].join("; ");
  const meta = `<meta http-equiv="Content-Security-Policy" content="${policy.replace(/"/g, "&quot;")}">`;
  const dir = opts.dir === "rtl" || opts.dir === "ltr" ? ` dir="${opts.dir}"` : "";
  return `<!doctype html><html${dir}><head>${meta}${opts.style ?? ""}${html.replace(/^\s*<!doctype[^>]*>/i, "")}`;
}

/**
 * Checks a view's `ui/open-link` request: only `https://` addresses, and the origin to show in the confirmation.
 *
 * @param url - The address the view asked to open.
 * @returns The parsed origin, or an error message.
 */
export function openLinkTarget(url: string): { origin: string; href: string } | { error: string } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { error: "Not a valid link." };
  }
  if (u.protocol !== "https:") return { error: "Only https links." };
  if (u.username || u.password) return { error: "Links with a user name or password are not opened." };
  return { origin: u.origin, href: u.href };
}
