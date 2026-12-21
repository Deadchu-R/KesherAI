import { fetchPublic } from "@kesher/agent";
import { readCapped } from "./travel/trip-from-link.js";

const POSITIONS_API = "https://www.comeet.co/careers-api/2.0/company/";
const PUBLIC_VALUE = /^[\w.-]+$/;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;

/** The public widget settings embedded in a company's careers page. */
export interface ComeetCredentials {
  uid: string;
  token: string;
}

/** A published position from the Comeet Careers API. */
export interface ComeetPosition {
  id: string;
  title: string;
  department?: string;
  location?: string;
  employmentType?: string;
  url?: string;
}

function credentials(uid: string | undefined, token: string | undefined): ComeetCredentials | undefined {
  if (uid && token && PUBLIC_VALUE.test(uid) && PUBLIC_VALUE.test(token) && uid !== "." && uid !== "..") {
    return { uid, token };
  }
  return undefined;
}

/**
 * Reads the public Comeet settings from inline widget initialization or an HTML tag's widget attributes.
 * @param html - The company careers page source.
 */
export function extractComeetCredentials(html: string): ComeetCredentials | undefined {
  const source = html.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
  const scripts = /(<script(?=\s|>)(?:"[^"]*"|'[^']*'|[^'">])*>)([\s\S]*?)<\/script\s*>/gi;
  for (const [, , script = ""] of source.matchAll(scripts)) {
    for (const [, settings = ""] of script.matchAll(/\bCOMEET\s*\.\s*init\s*\(\s*\{([^{}]*)\}/gi)) {
      const uid = /(?:^|,)\s*(?:"company-uid"|'company-uid'|companyUid)\s*:\s*["']([\w.-]+)["']/.exec(settings)?.[1];
      const token = /(?:^|,)\s*["']?token["']?\s*:\s*["']([\w.-]+)["']/.exec(settings)?.[1];
      const match = credentials(uid, token);
      if (match) return match;
    }
  }

  const markup = source.replace(scripts, "$1");
  for (const [tag] of markup.matchAll(/<[a-z][\w:-]*(?=[\s/>])(?:"[^"]*"|'[^']*'|[^'">])*>/gi)) {
    const attributes = new Map<string, string>();
    const attributesPattern = /\s+([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    for (const [, name = "", doubleQuoted, singleQuoted, bare] of tag.matchAll(attributesPattern)) {
      attributes.set(name.toLowerCase(), doubleQuoted ?? singleQuoted ?? bare ?? "");
    }
    const match = credentials(attributes.get("data-company-uid"), attributes.get("data-token") ?? attributes.get("data-company-token"));
    if (match) return match;
  }
  return undefined;
}

function object(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function string(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function positionUrl(row: Record<string, unknown>): string | undefined {
  for (const value of [row.url_comeet_hosted_page, row.url_public, row.url_active_page]) {
    const url = URL.parse(string(value) ?? "");
    if (url && (url.protocol === "https:" || url.protocol === "http:") && !url.username && !url.password) {
      return url.href;
    }
  }
  return undefined;
}

function parsePosition(value: unknown): ComeetPosition | undefined {
  const row = object(value);
  const id = string(row.uid);
  const title = string(row.name);
  if (!id || !title) return undefined;
  const place = object(row.location);
  const cityAndCountry = [string(place.city), string(place.country)].filter(Boolean).join(", ");
  return {
    id,
    title,
    department: string(row.department),
    location: string(row.location) ?? string(place.name) ?? (cityAndCountry || undefined),
    employmentType: string(row.employment_type),
    url: positionUrl(row),
  };
}

async function responseText(response: Response, source: string): Promise<string> {
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error(`${source} returned HTTP ${response.status}.`);
  }
  const body = await readCapped(response, MAX_RESPONSE_BYTES + 1);
  if (Buffer.byteLength(body) > MAX_RESPONSE_BYTES) throw new Error(`${source} returned a response that is too large.`);
  return body;
}

/**
 * Fetches a public careers page, discovers its Comeet company settings and returns its published positions.
 * @param careerPageUrl - A public HTTP(S) careers page.
 * @param request - The public fetch implementation, replaceable for offline tests.
 */
export async function fetchComeetPositions(
  careerPageUrl: string,
  request: typeof fetchPublic = fetchPublic,
): Promise<ComeetPosition[]> {
  const signal = AbortSignal.timeout(30_000);
  const { res: page } = await request(new URL(careerPageUrl), { signal });
  const settings = extractComeetCredentials(await responseText(page, "The careers page"));
  if (!settings) throw new Error("Comeet settings were not found on the careers page.");

  const url = new URL(`${encodeURIComponent(settings.uid)}/positions`, POSITIONS_API);
  url.searchParams.set("token", settings.token);
  const { res } = await request(url, { signal });
  const rows: unknown = JSON.parse(await responseText(res, "The Comeet Careers API"));
  if (!Array.isArray(rows)) throw new Error("The Comeet Careers API returned an invalid positions list.");
  return rows.map(parsePosition).filter((position) => position !== undefined);
}
