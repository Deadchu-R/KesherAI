/**
 * KesherAI's OAuth Client ID Metadata Document (CIMD, draft-ietf-oauth-client-id-metadata-document; the MCP
 * authorization spec's preferred way for a client to identify itself since 2025-11-25).
 *
 * Instead of registering itself with every sign-in server (RFC 7591), KesherAI uses an https address as its client id.
 * The sign-in server fetches that address and finds this document, which says who the client is and where the browser
 * may come back to. The Kesher Cloud hub serves it (apps/hub, `CLIENT_METADATA_PATH`), built from its own origin so a
 * self-hosted hub serves a matching one; the PC (packages/core mcp-oauth.ts) uses it only when a server says it
 * supports it (`client_id_metadata_document_supported`), else falls back to dynamic registration.
 *
 * Nothing here is secret: KesherAI is a public client (no secret, PKCE always), so the document holds no key.
 */

/** Where the hub serves the document (outside `/oauth/*`, so it never reaches the connector's own OAuth server). */
export const CLIENT_METADATA_PATH = "/kesherai-client.json";

/**
 * The loopback address the browser comes back to. RFC 8252 §7.3: for a native app's loopback address the sign-in
 * server must allow any port, so this one entry covers the random port KesherAI listens on.
 */
export const CLIENT_METADATA_REDIRECT = "http://127.0.0.1/callback";

/** The document's fields (RFC 7591 client metadata plus `client_id`). */
export interface ClientMetadataDocument {
  client_id: string;
  client_name: string;
  client_uri: string;
  redirect_uris: string[];
  grant_types: string[];
  response_types: string[];
  token_endpoint_auth_method: "none";
  application_type: "native";
}

/**
 * The client id (the document's own address) for a hub origin.
 *
 * @param origin - The hub's https origin, e.g. `https://hub.example.com` (a trailing slash is ignored).
 * @returns The full https address of the document.
 */
export function clientMetadataUrl(origin: string): string {
  return `${origin.replace(/\/+$/, "")}${CLIENT_METADATA_PATH}`;
}

/**
 * Builds the document for a hub origin. `client_id` must equal the address it is served from (the draft's rule), so it
 * is derived from the same origin.
 *
 * @param origin - The hub's https origin.
 * @returns The document.
 */
export function clientMetadataDocument(origin: string): ClientMetadataDocument {
  const base = origin.replace(/\/+$/, "");
  return {
    client_id: clientMetadataUrl(base),
    client_name: "KesherAI",
    client_uri: base,
    redirect_uris: [CLIENT_METADATA_REDIRECT],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
    application_type: "native",
  };
}
