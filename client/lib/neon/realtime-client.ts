import {
  createRealtimeClient,
  nodePostgresParsers,
  type RealtimeClient,
} from "@neon/realtime/client";

let browserRealtimeClient: RealtimeClient | null = null;

export function getNeonRealtimeUrl(): string | null {
  const url = process.env.NEXT_PUBLIC_NEON_REALTIME_URL?.trim();
  return url && url.length > 0 ? url : null;
}

export function isNeonRealtimeConfigured(): boolean {
  return getNeonRealtimeUrl() !== null;
}

export function getBrowserRealtimeClient(): RealtimeClient | null {
  if (typeof window === "undefined") {
    return null;
  }

  const url = getNeonRealtimeUrl();
  if (!url) {
    return null;
  }

  if (!browserRealtimeClient) {
    browserRealtimeClient = createRealtimeClient({
      url,
      parsers: nodePostgresParsers,
      logLevel: process.env.NODE_ENV === "development" ? "warn" : "error",
    });
  }

  return browserRealtimeClient;
}
