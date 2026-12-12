import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ApiClientError } from "../client";
import { describeApiError, isPermanentApiError } from "../errors";

describe("describeApiError", () => {
  it("maps known reason codes to actionable text", () => {
    const e = new ApiClientError(409, "Revision 3 is stale", { code: "version_conflict" });
    assert.match(describeApiError(e), /Someone else changed this/);
    assert.match(describeApiError(new ApiClientError(409, "x", { code: "last_owner" })), /at least one owner/);
  });

  it("shows a short, single-line server message for 4xx", () => {
    const e = new ApiClientError(400, "Choose a category for this sheet.");
    assert.equal(describeApiError(e), "Choose a category for this sheet.");
  });

  it("never echoes markup, multi-line or long server text", () => {
    assert.equal(describeApiError(new ApiClientError(400, "<b>boom</b>")), "Some details aren't valid. Check them and try again.");
    assert.equal(describeApiError(new ApiClientError(403, "a\nstack trace")), "Your role doesn't allow this action. Ask an owner or admin.");
    assert.equal(describeApiError(new ApiClientError(404, "x".repeat(400))), "This item no longer exists. It may have been deleted.");
  });

  it("hides server details on 5xx", () => {
    const e = new ApiClientError(500, "relation knowledge_jobs does not exist");
    assert.doesNotMatch(describeApiError(e), /knowledge_jobs/);
  });

  it("explains rate limits and network failures", () => {
    assert.match(describeApiError(new ApiClientError(429, "Too Many Requests", { retryAfterSeconds: 12 })), /12 seconds/);
    assert.match(describeApiError(new TypeError("Failed to fetch")), /connection/);
    assert.equal(describeApiError("weird", "fallback"), "fallback");
  });

  it("classifies permanent errors", () => {
    assert.equal(isPermanentApiError(new ApiClientError(403, "no")), true);
    assert.equal(isPermanentApiError(new ApiClientError(429, "slow down")), false);
    assert.equal(isPermanentApiError(new ApiClientError(503, "down")), false);
  });
});
