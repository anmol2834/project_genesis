import { cookies, headers } from "next/headers";

const SESSION_COOKIES = ["__Host-proxipilot_session", "proxipilot_session"];

export type ServerApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; code?: string };

/**
 * Calls the API from a Server Component with the caller's session cookie.
 * Never cached: authorization must reflect the membership as it is now.
 */
export async function serverApi<T>(apiPath: string): Promise<ServerApiResult<T>> {
  const jar = await cookies();
  const cookieHeader = SESSION_COOKIES.flatMap((name) => {
    const value = jar.get(name)?.value;
    return value ? [`${name}=${value}`] : [];
  }).join("; ");
  const origin = (process.env.API_INTERNAL_ORIGIN?.trim() || "http://localhost:4000").replace(/\/$/, "");
  try {
    const response = await fetch(`${origin}${apiPath}`, {
      headers: { ...(cookieHeader ? { cookie: cookieHeader } : {}), accept: "application/json" },
      cache: "no-store",
    });
    const body = (await response.json().catch(() => null)) as unknown;
    if (!response.ok) {
      const code =
        body && typeof body === "object" && "code" in body && typeof (body as { code: unknown }).code === "string"
          ? (body as { code: string }).code
          : undefined;
      return { ok: false, status: response.status, code };
    }
    return { ok: true, status: response.status, data: body as T };
  } catch {
    return { ok: false, status: 503, code: "api_unavailable" };
  }
}

/** Path (with query) of the current request, as recorded by proxy.ts. */
export async function currentPath(fallback: string): Promise<string> {
  const value = (await headers()).get("x-pathname");
  return value && value.startsWith("/") && !value.startsWith("//") ? value : fallback;
}

export function loginRedirectPath(returnTo: string, error?: string): string {
  const params = new URLSearchParams({ returnTo });
  if (error) params.set("error", error);
  return `/login?${params.toString()}`;
}
