import { test } from "node:test";
import assert from "node:assert/strict";
import { CLIENT_METADATA_PATH, CLIENT_METADATA_REDIRECT, clientMetadataDocument, clientMetadataUrl } from "./oauth-client-metadata.js";

test("client metadata document: client_id is the address it is served from; a public native client on loopback", () => {
  assert.equal(clientMetadataUrl("https://hub.example.com/"), `https://hub.example.com${CLIENT_METADATA_PATH}`);
  const d = clientMetadataDocument("https://hub.example.com");
  assert.equal(d.client_id, "https://hub.example.com/kesherai-client.json");
  assert.equal(d.client_uri, "https://hub.example.com");
  assert.deepEqual(d.redirect_uris, [CLIENT_METADATA_REDIRECT]);
  assert.equal(d.token_endpoint_auth_method, "none");
  assert.equal(d.application_type, "native");
  assert.ok(!("client_secret" in d), "no secret in a public document");
  // Outside /oauth/*, so the hub never forwards it to the connector's own OAuth server.
  assert.ok(!CLIENT_METADATA_PATH.startsWith("/oauth/") && !CLIENT_METADATA_PATH.startsWith("/.well-known/oauth-"));
});
