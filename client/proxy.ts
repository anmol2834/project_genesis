import { NextResponse, type NextRequest } from "next/server";

/**
 * Optimistic gate only: bounces requests that carry no session cookie to the
 * sign-in page (preserving the deep link). Real authentication and membership
 * checks happen server-side in each protected layout and in the API.
 */
const SESSION_COOKIES = ["__Host-proxipilot_session", "proxipilot_session"];

export function proxy(request: NextRequest) {
  const hasSession = SESSION_COOKIES.some((name) => request.cookies.has(name));
  const path = `${request.nextUrl.pathname}${request.nextUrl.search}`;
  if (!hasSession) {
    const login = new URL("/login", request.url);
    login.searchParams.set("returnTo", path);
    return NextResponse.redirect(login);
  }
  const headers = new Headers(request.headers);
  headers.set("x-pathname", path);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/w/:path*", "/app", "/onboarding", "/workspaces"],
};
