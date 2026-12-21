/**
 * The phone's own provider router (r-20261220-23-9, Roee 20.12): with the PC off, the phone answers through the free
 * cloud providers whose keys were synced to it end to end encrypted (the signed-in Google account's Drive sync or the
 * hub carry only the sealed blob; the key that opens it lives in the Android Keystore). Same rules as the PC: the
 * cheap one first, GhostCLI never gets a sensitive word, Gemini only through the plan and only for free research
 * (never an API key). Providers that need a machine are listed with the reason they are not available. Pure; the
 * phone and the computer show the same list.
 */

/** How a provider is reached. */
export type PhoneProviderKind =
  /** A key in the sealed vault: the phone calls the provider directly. */
  | "key"
  /** An OAuth token in the sealed vault: the phone calls directly while the token is valid. */
  | "oauth"
  /** A CLI or a plan: needs a machine to run it (the PC, or a hub-side runner when one exists). */
  | "cli";

/** One provider as the phone router knows it. */
export interface PhoneProviderInfo {
  id: string;
  kind: PhoneProviderKind;
  /** Cost rank, lower is cheaper (the PC's "cheap default" order). */
  cost: number;
  /** Terms-of-service limit, one line, for the research notes and the availability list. */
  terms: string;
}

/** The catalog (research 23-9). Keys never appear here. */
export const PHONE_PROVIDERS: readonly PhoneProviderInfo[] = [
  { id: "nvidia-nim", kind: "key", cost: 1, terms: "free tier, development use; the key is personal" },
  { id: "fc-openrouter", kind: "key", cost: 1, terms: "free models, rate limited per key" },
  { id: "fc-cloudflare", kind: "key", cost: 1, terms: "Workers AI free allowance per day" },
  { id: "fc-zhipu", kind: "key", cost: 1, terms: "free models, personal key" },
  { id: "fc-mistral", kind: "key", cost: 1, terms: "free tier, may train on data; no sensitive text" },
  { id: "opencode-go", kind: "cli", cost: 2, terms: "subscription CLI: runs only on a machine signed in as you" },
  { id: "ghostcli", kind: "cli", cost: 2, terms: "flat-rate relay: never sensitive text; runs on a machine" },
  { id: "codex", kind: "cli", cost: 3, terms: "subscription CLI: sign-in belongs to one user, no shared runner" },
  { id: "claude-code", kind: "cli", cost: 3, terms: "subscription CLI: personal use on your own machine only" },
  { id: "antigravity", kind: "cli", cost: 3, terms: "needs your OK on a machine for each run" },
  { id: "gemini", kind: "cli", cost: 2, terms: "through your plan only, never an API key; free research only" },
];

/** Words that keep a task away from GhostCLI and from providers that may train on the text (same spirit as the PC's check). */
const SENSITIVE = /password|passwd|secret|token|api[ _-]?key|private key|ssh|credential|bank|credit card|\bid number\b|סיסמ|סודי|טוקן|מפתח פרטי|כרטיס אשראי|חשבון בנק|תעודת זהות/i;

/** Whether a text has a sensitive word. */
export function hasSensitiveWord(text: string): boolean {
  return SENSITIVE.test(text);
}

/** What the router knows right now. */
export interface PhoneCloudInput {
  /** The question. */
  text: string;
  /** `research`: a free, read-only look-up (the only use of Gemini). `chat`: anything else. */
  need: "chat" | "research";
  /** Whether the PC can be reached. When it can, its path comes first. */
  pcOn: boolean;
  /** Provider ids with a sealed secret synced to this phone (opened with the Keystore key). */
  synced: ReadonlySet<string>;
  /** Provider ids whose quota is out today. */
  quotaOut?: ReadonlySet<string>;
  /** A hub-side runner exists for these CLI providers (none today). */
  hubRunners?: ReadonlySet<string>;
}

/** One line of the availability list. */
export interface PhoneProviderStatus {
  id: string;
  ok: boolean;
  /** Why it is not available (English key, see {@link phoneCloudReasonLabel}); empty when ok. */
  reason: string;
}

/** The router's answer. */
export interface PhoneCloudRoute {
  /** `pc` (preferred when on), a provider id to call directly from the phone, or `none`. */
  to: "pc" | "none" | string;
  providers: PhoneProviderStatus[];
}

/**
 * Picks where a question goes and says why the others are not available.
 *
 * @param i - The question and the phone's state.
 * @returns The pick (the PC when it is on, else the cheapest synced provider) and the status of every provider.
 */
export function routePhoneCloud(i: PhoneCloudInput): PhoneCloudRoute {
  const sensitive = hasSensitiveWord(i.text);
  const providers: PhoneProviderStatus[] = PHONE_PROVIDERS.map((p) => {
    let reason = "";
    if (p.id === "ghostcli" && sensitive) reason = "sensitive text, GhostCLI refuses";
    else if (p.id === "fc-mistral" && sensitive) reason = "sensitive text, this provider may train on it";
    else if (p.id === "gemini" && i.need !== "research") reason = "Gemini is for free research only";
    else if (i.quotaOut?.has(p.id)) reason = "quota is out";
    else if (p.kind === "cli") {
      if (!i.pcOn && !i.hubRunners?.has(p.id)) reason = "needs a machine: the PC is off and there is no hub runner";
      else if (!i.pcOn) reason = "hub runner not reachable from the phone yet";
    } else if (!i.synced.has(p.id)) reason = "no key synced to this phone";
    return { id: p.id, ok: reason === "", reason };
  });
  if (i.pcOn) return { to: "pc", providers };
  const byCost = [...PHONE_PROVIDERS].sort((a, b) => a.cost - b.cost);
  const pick = byCost.find((p) => p.kind !== "cli" && providers.find((s) => s.id === p.id)?.ok);
  return { to: pick ? pick.id : "none", providers };
}

/** Hebrew words for the router's reasons (the phone shows them in the user's language). */
const REASONS_HE: Record<string, string> = {
  "sensitive text, GhostCLI refuses": "טקסט רגיש, GhostCLI מסרב",
  "sensitive text, this provider may train on it": "טקסט רגיש, הספק עשוי לאמן על הטקסט",
  "Gemini is for free research only": "Gemini רק למחקר חינמי",
  "quota is out": "המכסה נגמרה",
  "needs a machine: the PC is off and there is no hub runner": "צריך מחשב: המחשב כבוי ואין מריץ באב",
  "hub runner not reachable from the phone yet": "המריץ באב עוד לא נגיש מהטלפון",
  "no key synced to this phone": "אין מפתח מסונכרן לטלפון הזה",
};

/**
 * A reason in words.
 *
 * @param reason - A reason from {@link routePhoneCloud}.
 * @param lang - `"he"` or `"en"`.
 * @returns The reason in that language; an unknown one stays as it is.
 */
export function phoneCloudReasonLabel(reason: string, lang: "he" | "en"): string {
  return lang === "he" ? (REASONS_HE[reason] ?? reason) : reason;
}

/** What goes to the cloud: only these fields, all base64. */
export interface SealedVault {
  v: 1;
  iv: string;
  data: string;
}

const b64 = (b: Uint8Array): string => Buffer.from(b).toString("base64");
const unb64 = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "base64"));

/**
 * Seals the provider secrets (AES-256-GCM, a fresh random IV each time) before they go to Drive or the hub. The key is
 * 32 random bytes that never leave the devices (the phone keeps it in the Android Keystore).
 *
 * @param secrets - Provider id → key or token.
 * @param key - The 32-byte vault key.
 * @returns The sealed blob: nothing in it is readable without the key.
 */
export async function sealVault(secrets: Readonly<Record<string, string>>, key: Uint8Array): Promise<SealedVault> {
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const k = await globalThis.crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt"]);
  const enc = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv }, k, new TextEncoder().encode(JSON.stringify(secrets)));
  return { v: 1, iv: b64(iv), data: b64(new Uint8Array(enc)) };
}

/**
 * Opens a sealed vault.
 *
 * @param blob - What {@link sealVault} made.
 * @param key - The 32-byte vault key.
 * @returns The secrets (only string values of known providers), or `null` when the key is wrong or the blob was changed.
 */
export async function openVault(blob: SealedVault, key: Uint8Array): Promise<Record<string, string> | null> {
  try {
    if (blob.v !== 1) return null;
    const k = await globalThis.crypto.subtle.importKey("raw", key, "AES-GCM", false, ["decrypt"]);
    const plain = await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(blob.iv) }, k, unb64(blob.data));
    const raw = JSON.parse(new TextDecoder().decode(plain)) as Record<string, unknown>;
    const known = new Set(PHONE_PROVIDERS.filter((p) => p.kind !== "cli").map((p) => p.id));
    const out: Record<string, string> = {};
    for (const [id, v] of Object.entries(raw)) if (known.has(id) && typeof v === "string" && v) out[id] = v;
    return out;
  } catch {
    return null;
  }
}
