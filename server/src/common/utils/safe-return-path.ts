const MAX_RETURN_PATH_LENGTH = 2048;
const BLOCKED_PREFIXES = ['/api/', '/_next/'];

/**
 * Accepts only same-origin, absolute-path return targets. Anything else
 * (protocol-relative, backslashes, control characters, API routes, foreign
 * origins) collapses to `fallback`.
 */
export function safeReturnPath(
  candidate: unknown,
  appOrigin: string,
  fallback = '/app',
): string {
  if (typeof candidate !== 'string') return fallback;
  const value = candidate.trim();
  if (
    value.length === 0 ||
    value.length > MAX_RETURN_PATH_LENGTH ||
    !value.startsWith('/') ||
    value.startsWith('//') ||
    value.includes('\\') ||
    // eslint-disable-next-line no-control-regex
    /[\u0000-\u001f\u007f]/.test(value)
  ) {
    return fallback;
  }

  let parsed: URL;
  let origin: string;
  try {
    origin = new URL(appOrigin).origin;
    parsed = new URL(value, origin);
  } catch {
    return fallback;
  }
  if (parsed.origin !== origin) return fallback;

  const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  const lower = parsed.pathname.toLowerCase();
  if (lower === '/api' || BLOCKED_PREFIXES.some((p) => lower.startsWith(p))) {
    return fallback;
  }
  return path;
}
