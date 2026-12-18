import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { apiUploadBinary, primeCsrfToken } from "../client";

describe("apiUploadBinary chunked upload", () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
  });

  it("splits payloads larger than chunkBytes into sequential PUT requests with chunk headers", async () => {
    primeCsrfToken("csrf-test-token");
    const calls: Array<{ url: string; method: string; headers: Headers; bytes: number }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const buf = init?.body instanceof Blob ? await init.body.arrayBuffer() : new ArrayBuffer(0);
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        headers: new Headers(init?.headers),
        bytes: buf.byteLength,
      });
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    const total = 700 * 1024; // 700 KiB with 256 KiB chunk floor -> 3 chunks (256k, 256k, 188k)
    const payload = new Blob([new Uint8Array(total).fill(0x41)]);
    const pcts: number[] = [];

    await apiUploadBinary("/api/v1/workspaces/ws1/knowledge/uploads/up1/content", payload, {
      chunkBytes: 256 * 1024,
      onProgress: ({ pct }) => pcts.push(pct),
    });

    assert.equal(calls.length, 3);
    assert.deepEqual(
      calls.map((c) => c.bytes),
      [256 * 1024, 256 * 1024, 188 * 1024],
    );
    assert.equal(calls[0].headers.get("x-upload-chunk-index"), "0");
    assert.equal(calls[0].headers.get("x-upload-chunk-total"), "3");
    assert.equal(calls[0].headers.get("x-upload-total-bytes"), String(total));
    assert.equal(calls[2].headers.get("x-upload-chunk-index"), "2");
    assert.equal(pcts.at(-1), 100);
  });
});
