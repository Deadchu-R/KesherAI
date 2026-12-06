import assert from "node:assert/strict";
import { test } from "node:test";
import { friendlyError, netFailure, netFailureText, shouldRetry } from "./net-errors";

test("netFailure: browser timeout texts and names are timeouts", () => {
  assert.equal(netFailure(new DOMException("signal timed out", "TimeoutError")), "timeout");
  assert.equal(netFailure(new Error("signal timed out")), "timeout");
  assert.equal(netFailure("The operation was aborted due to timeout"), "timeout");
  assert.equal(netFailure(new DOMException("The operation was aborted due to timeout", "AbortError")), "timeout");
});

test("netFailure: no network is offline, a stop is aborted, the rest is left alone", () => {
  assert.equal(netFailure(new TypeError("Failed to fetch")), "offline");
  assert.equal(netFailure(new TypeError("NetworkError when attempting to fetch resource.")), "offline");
  assert.equal(netFailure(new TypeError("Load failed")), "offline");
  assert.equal(netFailure(new DOMException("The user aborted a request.", "AbortError")), "aborted");
  assert.equal(netFailure(new Error("no-model")), undefined);
  assert.equal(netFailure(new TypeError("x is not a function")), undefined);
  assert.equal(netFailure(null), undefined);
});

test("friendlyError: raw network text never reaches the page; other messages stay", () => {
  const t = friendlyError(new DOMException("signal timed out", "TimeoutError"));
  assert.doesNotMatch(t, /signal timed out/);
  assert.equal(t, netFailureText("timeout"));
  assert.match(friendlyError(new TypeError("Failed to fetch"), true), /internet|אינטרנט/);
  assert.equal(friendlyError(new Error("Model not found")), "Model not found");
  assert.equal(friendlyError("plain"), "plain");
});

test("shouldRetry: only reads that timed out or found no network", () => {
  assert.equal(shouldRetry("timeout", "GET"), true);
  assert.equal(shouldRetry("offline", "get"), true);
  assert.equal(shouldRetry("timeout", "POST"), false);
  assert.equal(shouldRetry("aborted", "GET"), false);
  assert.equal(shouldRetry(undefined, "GET"), false);
});
