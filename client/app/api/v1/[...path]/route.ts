import { NextRequest } from "next/server";

const HOP_BY_HOP_REQUEST_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
  // Re-derived below; never trust client-supplied forwarding headers.
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-forwarded-port",
  "x-real-ip",
  "forwarded",
]);

/**
 * Number of trusted reverse proxies in front of this Next.js server (e.g. 1
 * behind an ALB). Next keeps an incoming X-Forwarded-For as-is, so the client
 * IP is the entry appended by the outermost trusted proxy; with 0 it is the
 * socket peer Next recorded.
 */
function clientIp(request: NextRequest): string | null {
  const hops = Number(process.env.TRUSTED_PROXY_HOPS ?? "0");
  const parts = (request.headers.get("x-forwarded-for") ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  const index = hops > 0 ? parts.length - hops : parts.length - 1;
  return parts[Math.max(0, Math.min(parts.length - 1, index))] ?? null;
}

const HOP_BY_HOP_RESPONSE_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailers",
  "transfer-encoding",
  "upgrade",
]);

function resolveUpstreamUrl(request: NextRequest, segments: string[]): string {
  const baseOrigin = (
    process.env.API_INTERNAL_ORIGIN?.trim() || "http://localhost:4000"
  ).replace(/\/$/, "");

  const joined = segments.join("/");
  let upstreamPath: string;
  if (joined === "health" || joined === "ready" || joined === "docs-json") {
    upstreamPath = `/${joined}`;
  } else {
    upstreamPath = joined.length > 0 ? `/api/v1/${joined}` : "/api/v1";
  }

  const search = request.nextUrl.search;
  return `${baseOrigin}${upstreamPath}${search}`;
}

async function forwardProxy(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  const { path = [] } = await context.params;
  const targetUrl = resolveUpstreamUrl(request, path);

  const forwardHeaders = new Headers();
  request.headers.forEach((value, key) => {
    if (!HOP_BY_HOP_REQUEST_HEADERS.has(key.toLowerCase())) {
      forwardHeaders.set(key, value);
    }
  });

  const ip = clientIp(request);
  if (ip) forwardHeaders.set("x-forwarded-for", ip);
  const host = request.headers.get("host");
  if (host) forwardHeaders.set("x-forwarded-host", host);
  forwardHeaders.set("x-forwarded-proto", request.nextUrl.protocol.replace(":", ""));

  const hasBody = request.method !== "GET" && request.method !== "HEAD";
  const upstreamInit: RequestInit & { duplex?: "half" } = {
    method: request.method,
    headers: forwardHeaders,
    redirect: "manual",
    cache: "no-store",
  };

  if (hasBody && request.body) {
    upstreamInit.body = request.body;
    upstreamInit.duplex = "half";
  }

  let upstream: Response;
  try {
    upstream = await fetch(targetUrl, upstreamInit);
  } catch {
    // Do not disclose internal upstream addresses or error details.
    return Response.json(
      {
        statusCode: 502,
        error: "Bad Gateway",
        code: "api_unavailable",
        message: "The API is temporarily unavailable",
      },
      { status: 502, headers: { "cache-control": "no-store" } },
    );
  }

  const responseHeaders = new Headers();
  upstream.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (lower === "set-cookie" || HOP_BY_HOP_RESPONSE_HEADERS.has(lower)) {
      return;
    }
    responseHeaders.set(key, value);
  });

  const getSetCookie = (
    upstream.headers as Headers & { getSetCookie?: () => string[] }
  ).getSetCookie;
  if (typeof getSetCookie === "function") {
    for (const cookie of getSetCookie.call(upstream.headers)) {
      responseHeaders.append("set-cookie", cookie);
    }
  } else {
    const singleCookie = upstream.headers.get("set-cookie");
    if (singleCookie) {
      responseHeaders.append("set-cookie", singleCookie);
    }
  }

  const contentType = upstream.headers.get("content-type") ?? "";
  if (contentType.includes("text/event-stream")) {
    responseHeaders.set("Cache-Control", "no-cache, no-transform");
    responseHeaders.set("X-Accel-Buffering", "no");
    responseHeaders.set("Connection", "keep-alive");
  }

  // Pass upstream.body ReadableStream through unmodified so SSE events stream without buffering
  return new Response(upstream.body, {
    status: upstream.status,
    statusText: upstream.statusText,
    headers: responseHeaders,
  });
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  return forwardProxy(request, context);
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  return forwardProxy(request, context);
}

export async function PUT(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  return forwardProxy(request, context);
}

export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  return forwardProxy(request, context);
}

export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  return forwardProxy(request, context);
}

export async function OPTIONS(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  return forwardProxy(request, context);
}

export async function HEAD(
  request: NextRequest,
  context: { params: Promise<{ path?: string[] }> },
): Promise<Response> {
  return forwardProxy(request, context);
}
