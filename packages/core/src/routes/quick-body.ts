/**
 * The one-time-code buttons on the phone's notifications (quick-approve / run / cancel / answer / install) are POSTs
 * with no body. Android's HttpURLConnection sends such a POST as `Content-Type: application/x-www-form-urlencoded`,
 * which Fastify refuses with 415 before the route runs, so the phone said "Could not reach the computer" and the
 * answer was lost (found on Roee's phone 29.11). Routes registered in a scope made with this accept any content type
 * and ignore the body (at most 1 KB is read): the one-time code in the address is all they use.
 */
import type { FastifyInstance } from "fastify";

/**
 * Lets the routes of this scope take any body type, read up to 1 KB and ignored.
 *
 * @param scope - A Fastify scope made with `app.register`, holding only the quick button routes.
 */
export function ignoreQuickBody(scope: FastifyInstance): void {
  scope.addContentTypeParser("*", { parseAs: "string", bodyLimit: 1024 }, (_req, _body, done) => done(null, {}));
}
