/**
 * A circuit breaker per route: one provider endpoint that keeps failing stops receiving new requests for a while, then
 * lets one trial through. Decoupled from rate limits — a 429 is a limit, not a failure, and never opens the circuit.
 */

/** Where a route's circuit stands: requests go, requests are rejected, or one trial at a time. */
export type CircuitState = "closed" | "open" | "half-open";

/** Thrown instead of calling a route whose circuit is open (or a half-open route whose trial is already running). */
export class RouteCircuitOpenError extends Error {
  /** Milliseconds until the route may be tried again. */
  readonly retryInMs: number;

  constructor(readonly route: string, retryInMs: number) {
    super(`The route ${route} is paused after repeated failures; try again in ${Math.ceil(retryInMs / 1000)}s.`);
    this.name = "RouteCircuitOpenError";
    this.retryInMs = retryInMs;
  }
}

/**
 * A 200 response whose body could not be used: no body, HTML where JSON was expected, a stream with no events. The
 * route answered but did not serve the request — a failure of the route, unlike a 429.
 *
 * @param message - What was wrong with the body.
 * @returns The error to throw; {@link isRouteFailure} counts it.
 */
export function corruptStream(message: string): Error {
  return Object.assign(new Error(message), { status: 200, routeFailure: true });
}

/**
 * Whether a failed call means the route itself is broken: a 5xx (529 among them), a TLS/socket error, or a corrupt or
 * empty 200 (marked by {@link corruptStream}). A 429 or any other 4xx is a limit or a bad request, never a broken
 * route; neither is the caller's own cancellation or one of the streaming timeouts.
 *
 * @param err - The error the call failed with.
 * @returns True when the failure should open the route's circuit.
 */
export function isRouteFailure(err: unknown): boolean {
  const e = err as
    | { status?: number; routeFailure?: boolean; message?: string; cause?: { code?: string; message?: string } }
    | undefined;
  if (e?.routeFailure) return true;
  if (typeof e?.status === "number" && e.status >= 500) return true;
  const cause = e?.cause;
  const text = `${(err as Error)?.name ?? ""} ${e?.message ?? ""} ${cause?.code ?? ""} ${cause?.message ?? ""}`;
  if (/→\s*5\d{2}\b/.test(text)) return true; // an error message that carries the status, e.g. "POST … → 529 …"
  return /\b(ECONNREFUSED|ECONNRESET|EPIPE|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|UND_ERR|UNABLE_TO_VERIFY|DEPTH_ZERO_SELF_SIGNED|CERT_HAS_EXPIRED|SELF_SIGNED_CERT_IN_CHAIN)\b|fetch failed|socket hang up|TLS|SSL|certificate/i.test(
    text,
  );
}

/**
 * Parse one stream event. A body that is not JSON means the route answered 200 without serving the request, so the
 * error is marked for {@link isRouteFailure}.
 *
 * @param data - One SSE `data` payload.
 * @returns The parsed event.
 */
export function parseStreamJSON<T>(data: string): T {
  try {
    return JSON.parse(data) as T;
  } catch {
    throw corruptStream(`The stream is not JSON: ${data.slice(0, 120)}`);
  }
}

/** One route's bookkeeping. */
interface RouteCircuit {
  /** Consecutive failures counted while the circuit is closed. */
  failures: number;
  /** When the open cooldown ends; 0 while closed. */
  openUntil: number;
  /** A half-open trial request is in flight. */
  trial: boolean;
}

/**
 * Per-route circuit breaker. After `threshold` failures in a row a route opens and rejects calls for `openMs`, then one
 * trial call goes through (half-open). A healthy call closes it; only failures {@link isRouteFailure} counts open it —
 * a 429 leaves the circuit closed and requests flowing.
 */
export class RouteBreaker {
  private readonly routes = new Map<string, RouteCircuit>();

  constructor(
    private readonly openMs = 30_000,
    private readonly threshold = 1,
  ) {}

  /** The route's state now. */
  state(route: string, now = Date.now()): CircuitState {
    const c = this.routes.get(route);
    if (!c || c.openUntil === 0) return "closed";
    return now < c.openUntil ? "open" : "half-open";
  }

  /**
   * Call before a request: throws {@link RouteCircuitOpenError} while the route is open, and while a half-open trial
   * is already running — a half-open route takes exactly one trial at a time.
   */
  before(route: string, now = Date.now()): void {
    const c = this.routes.get(route);
    if (!c || c.openUntil === 0) return;
    if (now < c.openUntil) throw new RouteCircuitOpenError(route, c.openUntil - now);
    if (c.trial) throw new RouteCircuitOpenError(route, this.openMs);
    c.trial = true;
  }

  /** A healthy call: the route closes and its failure count clears. */
  success(route: string): void {
    const c = this.routes.get(route);
    if (!c) return;
    c.failures = 0;
    c.openUntil = 0;
    c.trial = false;
  }

  /**
   * A failed call; returns true when the circuit opened. Failures {@link isRouteFailure} does not count (a 429, an
   * aborted call, a streaming timeout) leave the route where it was — only the half-open trial slot is always released.
   */
  failure(route: string, err: unknown, now = Date.now()): boolean {
    const c = this.routes.get(route) ?? { failures: 0, openUntil: 0, trial: false };
    this.routes.set(route, c);
    c.trial = false;
    if (!isRouteFailure(err)) return false;
    const halfOpen = c.openUntil !== 0 && now >= c.openUntil;
    c.failures += 1;
    if (halfOpen || c.failures >= this.threshold) {
      c.openUntil = now + this.openMs;
      c.failures = 0;
    }
    return now < c.openUntil;
  }
}

/** The breaker every provider route call goes through, keyed by the request's URL. */
export const routeBreaker = new RouteBreaker();
