"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { AuthSplitShell } from "./AuthSplitShell";
import {
  CodeField,
  didConfirmationSendFail,
  EMAIL_PATTERN,
  EmailField,
  EXPO_EASE,
  noticeFromError,
  PasswordField,
  StatusNotice,
  useResendCooldown,
  type Notice,
} from "./AuthFormBits";
import { GoogleBrandIcon } from "./GoogleBrandIcon";
import { LOGIN_SHOWCASE_MODES } from "./auth-data";
import {
  AUTH_ERROR_MESSAGES,
  clearLegacyWorkspaceStorage,
  LOGIN_ERROR_MESSAGES,
  safeClientPath,
} from "./auth-messages";
import {
  answerSignInChallenge,
  ApiClientError,
  buildLoginUrl,
  confirmSignUp,
  fetchSessionStatus,
  logout,
  passwordSignIn,
  resendSignUpCode,
  type MfaChallenge,
  type PasswordSignInResult,
} from "@/lib/api/client";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import { useAuthConfig } from "./useAuthConfig";
import styles from "./AuthLayout.module.scss";

type Step =
  | { kind: "credentials" }
  | { kind: "challenge"; challenge: MfaChallenge; delivery: string | null }
  | { kind: "verify" };

const CHALLENGE_COPY: Record<MfaChallenge, string> = {
  totp: "Enter the 6-digit code from your authenticator app.",
  sms: "Enter the code we sent by SMS.",
  email: "Enter the code we emailed you.",
  new_password: "Your administrator requires a new password before you continue.",
};

export function LoginClientView() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const returnTo = safeClientPath(searchParams.get("returnTo"));
  const errorCode = searchParams.get("error");
  const switching = searchParams.get("switch") === "1";
  const queryClient = useQueryClient();

  const [step, setStep] = React.useState<Step>({ kind: "credentials" });
  const [email, setEmail] = React.useState(searchParams.get("email") ?? "");
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [newPassword, setNewPassword] = React.useState("");
  const [remember, setRemember] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const { resending, setResending, cooldown, markSent, resetCooldown } = useResendCooldown();
  const [notice, setNotice] = React.useState<Notice>(() => {
    if (errorCode) {
      return { tone: "error", text: LOGIN_ERROR_MESSAGES[errorCode] ?? LOGIN_ERROR_MESSAGES.callback_failed };
    }
    if (searchParams.get("verified")) {
      return {
        tone: "info",
        text: "Email verified! Sign in with your password below, or click Forgot password? if you used another password earlier.",
      };
    }
    if (searchParams.get("exists")) {
      return {
        tone: "info",
        text: "An account already uses this email. Sign in below or reset your password.",
      };
    }
    if (searchParams.get("reset")) return { tone: "info", text: "Password updated. Sign in with your new password." };
    return searchParams.get("signedOut") ? { tone: "info", text: "You have been signed out." } : null;
  });

  const config = useAuthConfig();
  const session = useQuery({
    queryKey: workspaceQueryKeys.session(),
    queryFn: fetchSessionStatus,
    staleTime: 0,
  });

  React.useEffect(() => {
    clearLegacyWorkspaceStorage();
  }, []);

  // "Switch account": end the current session first, then show the form.
  React.useEffect(() => {
    if (switching && session.data?.authenticated) {
      void logout()
        .catch(() => undefined)
        .finally(() => {
          queryClient.clear();
          router.replace(`/login${returnTo !== "/app" ? `?returnTo=${encodeURIComponent(returnTo)}` : ""}`);
        });
    }
  }, [switching, session.data?.authenticated, queryClient, returnTo, router]);

  // Already signed in: continue to the requested page instead of re-authenticating.
  React.useEffect(() => {
    if (session.data?.authenticated && !errorCode && !switching) {
      router.replace(returnTo);
    }
  }, [session.data?.authenticated, errorCode, switching, returnTo, router]);

  const {
    isHostedOnly,
    passwordMode,
    googleEnabled,
    authUnavailable,
    configUnreachable,
    rememberDays,
    passwordMinLength,
    passwordResetUrl,
  } = config;
  const trimmedEmail = email.trim().toLowerCase();
  const effectiveNotice: Notice =
    notice ??
    (authUnavailable
      ? { tone: "error", text: LOGIN_ERROR_MESSAGES.auth_unavailable }
      : configUnreachable
        ? { tone: "error", text: "Sign-in service is temporarily unreachable. Retrying…" }
        : null);
  const blockCrossAccountAutofill =
    switching || Boolean(searchParams.get("email")) || returnTo.startsWith("/invite");

  const redirectToProvider = (provider?: "google") => {
    if (authUnavailable || (config.data && !config.data.oidcEnabled)) {
      setNotice({ tone: "error", text: LOGIN_ERROR_MESSAGES.auth_unavailable });
      return;
    }
    setBusy(true);
    setNotice({ tone: "info", text: provider === "google" ? "Redirecting to Google…" : "Redirecting to secure sign-in…" });
    window.location.assign(
      buildLoginUrl({
        returnTo,
        remember,
        provider,
        loginHint: EMAIL_PATTERN.test(trimmedEmail) ? trimmedEmail : undefined,
      }),
    );
  };

  const finish = (result: PasswordSignInResult) => {
    if (result.status === "signed_in") {
      setPassword("");
      setNewPassword("");
      queryClient.clear();
      setNotice({ tone: "info", text: "Signed in. Opening your workspace…" });
      router.replace(safeClientPath(result.redirectTo, returnTo));
      router.refresh();
      return;
    }
    if (result.status === "challenge") {
      setCode("");
      setStep({ kind: "challenge", challenge: result.challenge, delivery: result.delivery });
      setNotice(
        result.challenge === "email" || result.challenge === "sms"
          ? {
              tone: "info",
              text: result.delivery
                ? `We sent a verification code to ${result.delivery}.`
                : `Check your ${result.challenge === "sms" ? "phone" : "email"} for your verification code.`,
            }
          : null,
      );
      setBusy(false);
      return;
    }
    // MFA enrolment or other provider-only steps continue on the hosted page.
    redirectToProvider();
  };

  const signInWithPassword = async () => {
    setBusy(true);
    setNotice(null);
    try {
      finish(await passwordSignIn({ email: trimmedEmail, password, remember, returnTo }));
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiClientError && error.code === "confirmation_required") {
        setCode("");
        resetCooldown();
        setStep({ kind: "verify" });
        setNotice(
          didConfirmationSendFail(error)
            ? { tone: "error", text: error.message }
            : { tone: "info", text: `We sent a verification code to ${trimmedEmail}.` },
        );
        return;
      }
      if (error instanceof ApiClientError && error.code === "password_reset_required") {
        router.push(`/forgot-password?email=${encodeURIComponent(trimmedEmail)}&required=1`);
        return;
      }
      setNotice(noticeFromError(error));
    }
  };

  const handleCredentials = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!passwordMode) {
      if (trimmedEmail && !EMAIL_PATTERN.test(trimmedEmail)) {
        setNotice({ tone: "error", text: "Please enter a valid work email address." });
        return;
      }
      redirectToProvider();
      return;
    }
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setNotice({ tone: "error", text: "Please enter a valid work email address." });
      return;
    }
    if (!password) {
      setNotice({ tone: "error", text: "Please enter your password." });
      return;
    }
    void signInWithPassword();
  };

  const handleChallenge = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (step.kind !== "challenge") return;
    const isNewPassword = step.challenge === "new_password";
    if (isNewPassword ? newPassword.length < passwordMinLength : code.length < 4) {
      setNotice({ tone: "error", text: isNewPassword ? "Choose a longer password." : "Enter the full code." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      finish(await answerSignInChallenge(isNewPassword ? { newPassword } : { code }));
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiClientError && error.code === "challenge_expired") {
        setStep({ kind: "credentials" });
      }
      setNotice(noticeFromError(error));
    }
  };

  const handleVerify = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (code.length < 4) {
      setNotice({ tone: "error", text: "Enter the full code from your email." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await confirmSignUp({ email: trimmedEmail, code });
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiClientError && error.code === "account_exists") {
        setCode("");
        setStep({ kind: "credentials" });
        setNotice({ tone: "info", text: AUTH_ERROR_MESSAGES.account_exists });
        return;
      }
      setNotice(noticeFromError(error));
      return;
    }
    try {
      // The password is still in memory from this form: finish signing in.
      finish(await passwordSignIn({ email: trimmedEmail, password, remember, returnTo }));
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiClientError && error.code === "password_reset_required") {
        router.push(`/forgot-password?email=${encodeURIComponent(trimmedEmail)}&required=1`);
        return;
      }
      if (error instanceof ApiClientError && error.code === "invalid_credentials") {
        setCode("");
        setStep({ kind: "credentials" });
        setNotice({
          tone: "info",
          text: "Email verified! Sign in with your existing password below, or reset it.",
        });
        return;
      }
      setNotice(noticeFromError(error));
    }
  };

  const resend = async () => {
    if (busy || resending || cooldown > 0) return;
    setResending(true);
    setNotice(null);
    try {
      await resendSignUpCode(trimmedEmail);
      markSent();
      setNotice({ tone: "info", text: "A new code is on its way. Check your inbox and spam folder." });
    } catch (error) {
      setNotice(noticeFromError(error));
    } finally {
      setResending(false);
    }
  };

  const backToCredentials = () => {
    setStep({ kind: "credentials" });
    setCode("");
    setNotice(null);
  };

  const signupHref = returnTo !== "/app" ? `/signup?returnTo=${encodeURIComponent(returnTo)}` : "/signup";
  const heading =
    step.kind === "challenge" ? "Verify it's you" : step.kind === "verify" ? "Verify your email" : "Welcome back";
  const subheading =
    step.kind === "challenge"
      ? step.delivery
        ? `${CHALLENGE_COPY[step.challenge]} (${step.delivery})`
        : CHALLENGE_COPY[step.challenge]
      : step.kind === "verify"
        ? "Enter the code we emailed you to activate your account."
        : isHostedOnly
          ? "Continue with your work email. Passwords, verification and MFA are handled by our secure identity provider."
          : googleEnabled
            ? "Sign in with your work email and password, or continue with Google."
            : "Sign in with your work email and password.";

  return (
    <AuthSplitShell
      sectionAriaLabel="Sign in to proxipilot"
      heading={heading}
      subheading={subheading}
      showcaseAriaLabel="proxipilot B2B quotation platform preview"
      showcaseHeadline="Your central workspace for verified quotes & sales ops"
      showcasePillText="Isolated per company · Source-cited pricing"
      showcaseModes={LOGIN_SHOWCASE_MODES}
      showcaseTabListLabel="Workspace insight modes"
      showcaseLayoutNamespace="login-showcase"
      footerPrompt={
        <p className={styles.signupPromptRow}>
          Don&rsquo;t have an account?
          <Link href={signupHref} className={styles.signupLink}>
            Sign up
          </Link>
        </p>
      }
    >
      {step.kind === "credentials" ? (
        <motion.form
          key="credentials"
          className={styles.authForm}
          onSubmit={handleCredentials}
          noValidate
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.48, delay: 0.16, ease: EXPO_EASE }}
        >
          <EmailField
            id="login-email"
            value={email}
            placeholder={isHostedOnly ? "Work email (optional)" : "Work email"}
            preventAutofill={blockCrossAccountAutofill}
            onChange={(value) => {
              setEmail(value);
              setNotice(null);
            }}
          />
          {passwordMode ? (
            <PasswordField
              id="login-password"
              value={password}
              preventAutofill={blockCrossAccountAutofill}
              onChange={(value) => {
                setPassword(value);
                setNotice(null);
              }}
            />
          ) : null}

          <div className={styles.optionsRow}>
            <label className={styles.checkboxLabel}>
              <input
                type="checkbox"
                checked={remember}
                onChange={(e) => setRemember(e.target.checked)}
                className={styles.checkboxInput}
              />
              <span>Keep me signed in for {rememberDays} days</span>
            </label>
            {passwordMode ? (
              <Link
                href={`/forgot-password${EMAIL_PATTERN.test(trimmedEmail) ? `?email=${encodeURIComponent(trimmedEmail)}` : ""}`}
                className={styles.forgotLinkBtn}
              >
                Forgot password?
              </Link>
            ) : passwordResetUrl ? (
              <a href={passwordResetUrl} className={styles.forgotLinkBtn}>
                Forgot password?
              </a>
            ) : null}
          </div>

          <StatusNotice notice={effectiveNotice} />

          <button
            type="submit"
            className={styles.signInPrimaryBtn}
            disabled={busy || authUnavailable}
            aria-busy={busy}
          >
            <span>{busy ? "Signing in…" : "Sign in"}</span>
          </button>

          {googleEnabled ? (
            <button
              type="button"
              onClick={() => redirectToProvider("google")}
              className={styles.googleBtn}
              disabled={busy}
            >
              <GoogleBrandIcon />
              <span>Continue with Google</span>
            </button>
          ) : null}
        </motion.form>
      ) : step.kind === "challenge" ? (
        <motion.form
          key="challenge"
          className={styles.authForm}
          onSubmit={handleChallenge}
          noValidate
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.36, ease: EXPO_EASE }}
        >
          {step.challenge === "new_password" ? (
            <PasswordField
              id="login-new-password"
              value={newPassword}
              onChange={setNewPassword}
              placeholder="New password"
              autoComplete="new-password"
              showStrength
              minLength={passwordMinLength}
            />
          ) : (
            <CodeField id="login-mfa-code" value={code} onChange={setCode} label="6-digit code" />
          )}
          <StatusNotice notice={notice} />
          <button type="submit" className={styles.signInPrimaryBtn} disabled={busy} aria-busy={busy}>
            <span>{busy ? "Verifying…" : "Continue"}</span>
          </button>
          <button type="button" className={styles.googleBtn} onClick={backToCredentials} disabled={busy}>
            <span>Use a different account</span>
          </button>
        </motion.form>
      ) : (
        <motion.form
          key="verify"
          className={styles.authForm}
          onSubmit={handleVerify}
          noValidate
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.36, ease: EXPO_EASE }}
        >
          <EmailField id="login-verify-email" value={trimmedEmail} readOnly />
          <CodeField id="login-verify-code" value={code} onChange={setCode} />
          <div className={styles.optionsRow}>
            <button
              type="button"
              className={styles.forgotLinkBtn}
              disabled={busy || resending || cooldown > 0}
              onClick={() => void resend()}
            >
              {resending ? "Sending code…" : cooldown > 0 ? `Resend code (${cooldown}s)` : "Resend code"}
            </button>
            <button type="button" className={styles.forgotLinkBtn} onClick={backToCredentials}>
              Back
            </button>
          </div>
          <StatusNotice notice={notice} />
          <button type="submit" className={styles.signInPrimaryBtn} disabled={busy} aria-busy={busy}>
            <span>{busy ? "Verifying…" : "Verify and sign in"}</span>
          </button>
        </motion.form>
      )}
    </AuthSplitShell>
  );
}
