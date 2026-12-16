/** User-facing copy for server error codes (never echo raw provider errors). */
export const LOGIN_ERROR_MESSAGES: Record<string, string> = {
  login_expired: "Your sign-in attempt expired or was already used. Please sign in again.",
  provider_denied: "Sign-in was cancelled at the identity provider.",
  callback_failed: "We couldn't verify the sign-in response. Please try again.",
  auth_unavailable: "Sign-in is temporarily unavailable. Please try again in a moment.",
  session_expired: "Your session has expired. Please sign in again.",
  access_removed: "Your access to that workspace was removed. Sign in to continue elsewhere.",
};

/** Copy for password / verification / MFA error codes returned by the API. */
export const AUTH_ERROR_MESSAGES: Record<string, string> = {
  ...LOGIN_ERROR_MESSAGES,
  invalid_credentials: "Incorrect email or password.",
  confirmation_required: "Verify your email to finish signing up. We've sent you a new code.",
  password_reset_required: "Your password must be reset before you can sign in.",
  code_invalid: "That code is incorrect or already used. Check the latest email and try again.",
  code_expired: "That code has expired. Request a new one.",
  account_exists: "An account already uses this email. Sign in or reset your password.",
  challenge_expired: "This verification step expired. Please sign in again.",
  code_delivery_failed: "We couldn't send the code. Please try again shortly.",
  mfa_pool_unsupported: "Authenticator app MFA is not enabled on this identity pool.",
  rate_limited: "Too many attempts. Wait a few minutes and try again.",
  auth_failed: "We couldn't verify the sign-in. Please try again.",
  csrf_origin: "This request was blocked for your security. Reload the page and try again.",
  invalid_request: "Please check the details and try again.",
  api_unavailable: "Sign-in is temporarily unavailable. Please try again in a moment.",
};

export const INVITATION_ERROR_MESSAGES: Record<string, string> = {
  invitation_invalid: "This invitation link isn't valid. Ask the workspace administrator to resend it.",
  invitation_expired: "This invitation has expired. Ask the workspace administrator to resend it.",
  invitation_revoked: "This invitation was revoked by the workspace.",
  invitation_used: "This invitation has already been used.",
  invitation_email_mismatch:
    "This invitation belongs to a different email address. Sign in with the invited email to accept it.",
  email_unverified: "Verify your email address with the sign-in provider, then try again.",
  already_member: "You're already a member of this workspace.",
  otp_required: "Confirm the 6-digit verification code sent to your email address before joining.",
  otp_invalid: "That verification code or email does not match this invitation.",
  otp_expired: "Your 6-digit verification code expired. Request a new code.",
  otp_locked: "Too many incorrect attempts. Request a fresh verification code.",
  resend_cooldown: "Please wait a few seconds before requesting another email.",
  mail_delivery_failed: "We couldn't deliver the verification email right now. Please try again shortly.",
  mail_unavailable: "Verification email delivery is unavailable right now.",
  invitation_unavailable: "We couldn't check this invitation right now. Please try again in a moment.",
};

/** Same-origin path guard for client-side redirects (mirrors the API rule). */
export function safeClientPath(candidate: string | null | undefined, fallback = "/app"): string {
  if (!candidate) return fallback;
  const value = candidate.trim();
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || value.length > 2048) {
    return fallback;
  }
  if (/[\u0000-\u001f\u007f]/.test(value) || value.toLowerCase().startsWith("/api/")) return fallback;
  return value;
}

/** Removes pre-auth demo data that older builds kept in localStorage. */
export function clearLegacyWorkspaceStorage(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const key = window.localStorage.key(i);
      if (key?.startsWith("proxipilot:")) keys.push(key);
      // Older builds keyed schedule/integration settings by workspace only (not per user).
      if (key && /^proxipilot\.(integrations|schedule\.v3)\.[0-9a-f-]{36}$/i.test(key)) keys.push(key);
    }
    keys.forEach((key) => window.localStorage.removeItem(key));
  } catch {
    /* storage unavailable (private mode / blocked): nothing to clear */
  }
}
