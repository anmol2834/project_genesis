import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { resetCsrfToken } from "../../api/client";
import { fetchIndexStatus, replayJob } from "../operations";
import type { KnowledgeScope } from "../adapter";

const scope: KnowledgeScope = {
  userId: "u-1",
  workspaceId: "ws/../other",
  workspaceSlug: "alpha",
  companyName: "Alpha",
  businessType: null,
  capabilities: ["knowledge.read", "knowledge.publish"],
};

type Call = { url: string; init?: RequestInit };
const realFetch = globalThis.fetch;

function stubFetch(responses: Record<string, unknown>): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    const key = Object.keys(responses).find((k) => url.includes(k));
    return new Response(JSON.stringify(key ? responses[key] : {}), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return calls;
}

afterEach(() => {
  globalThis.fetch = realFetch;
  resetCsrfToken();
});

describe("knowledge operations client", () => {
  it("encodes the workspace id so a path can never escape its tenant", async () => {
    const calls = stubFetch({ "index-status": { model: "m", generations: [], jobs: [] } });
    await fetchIndexStatus(scope);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /\/workspaces\/ws%2F\.\.%2Fother\/knowledge\/index-status$/);
    assert.equal(calls[0].init?.credentials, "include");
  });

  it("attaches the in-memory CSRF token to replay and never puts it in the URL", async () => {
    const calls = stubFetch({ "auth/session": { authenticated: true, csrfToken: "tok-123" }, "/replay": { replayed: true } });
    const res = await replayJob(scope, "job-1");
    assert.deepEqual(res, { replayed: true });
    const post = calls.find((c) => c.url.includes("/replay"));
    assert.ok(post);
    assert.equal(post.init?.method, "POST");
    assert.equal(new Headers(post.init?.headers).get("x-csrf-token"), "tok-123");
    assert.doesNotMatch(post.url, /tok-123/);
  });
});
