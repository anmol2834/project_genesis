/**
 * Stricter per-route limits for authentication and invitation endpoints,
 * keyed by user (when signed in) or client IP. Read once at startup.
 */
const limit = (name: string, fallback: number) => {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
};

export const authThrottle = () => ({
  default: { limit: limit('AUTH_THROTTLE_LIMIT', 20), ttl: 60_000 },
});

export const invitationThrottle = () => ({
  default: { limit: limit('INVITATION_THROTTLE_LIMIT', 20), ttl: 60_000 },
});
