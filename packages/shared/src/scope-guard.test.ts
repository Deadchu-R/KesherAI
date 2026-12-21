import { test } from "node:test";
import assert from "node:assert/strict";
import { checkScope } from "./scope-guard.js";

const rules = { hosts: ["localhost", "127.0.0.1"], paths: ["/api"], ports: [8080] };

test("scope: allows only listed host, port and path prefix", () => {
  assert.equal(checkScope("http://localhost:8080/api/tasks?x=1", rules).allowed, true);
  assert.equal(checkScope("http://localhost:8080/api", rules).allowed, true);
  assert.equal(checkScope("http://evil.test:8080/api", rules).allowed, false);
  assert.equal(checkScope("http://localhost:9999/api", rules).allowed, false);
  assert.equal(checkScope("http://localhost:8080/apix", rules).allowed, false);
});

test("scope: denies by default (empty scope, bad input, schemes, credentials, traversal)", () => {
  assert.equal(checkScope("http://localhost/", { hosts: [] }).allowed, false);
  assert.equal(checkScope("nonsense", rules).allowed, false);
  assert.equal(checkScope("file:///etc/passwd", rules).allowed, false);
  assert.equal(checkScope("http://user:pw@localhost:8080/api", rules).allowed, false);
  assert.equal(checkScope("http://localhost:8080/api/%2e%2e/admin", rules).allowed, false);
  assert.equal(checkScope("http://localhost:8080/api/../admin", rules).allowed, false);
});
