"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { AuthSplitShell } from "./AuthSplitShell";
import {
  CodeField,
  EMAIL_PATTERN,
  EmailField,
  EXPO_EASE,
  noticeFromError,
  PasswordField,
  StatusNotice,
  useResendCooldown,
  type Notice,
} from "./AuthFormBits";
import { LOGIN_SHOWCASE_MODES } from "./auth-data";
import { LOGIN_ERROR_MESSAGES } from "./auth-messages";
import {
  passwordSignIn,
  requestPasswordReset,
  resetPassword,
} from "@/lib/api/client";
import { useAuthConfig } from "./useAuthConfig";
import styles from "./AuthLayout.module.scss";

/** Password reset: Cognito emails a code; the new password also ends every other session. */
export function ForgotPasswordClientView() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const [step, setStep] = React.useState<"email" | "reset">("email");
  const [email, setEmail] = React.useState(searchParams.get("email") ?? "");
  const [code, setCode] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const { resending, setResending, cooldown, markSent, resetCooldown } = useResendCooldown();
  const [notice, setNotice] = React.useState<Notice>(
    searchParams.get("required") ? { tone: "info", text: "Your password must be reset before you can sign in." } : null,
  );

  const config = useAuthConfig();
  const minLength = config.passwordMinLength;
  const unavailable = Boolean(config.data && !config.data.passwordEnabled);
  const trimmedEmail = email.trim().toLowerCase();
  const effectiveNotice: Notice =
    notice ??
    (unavailable
      ? { tone: "error", text: LOGIN_ERROR_MESSAGES.auth_unavailable }
      : config.configUnreachable
        ? { tone: "error", text: "Sign-in service is temporarily unreachable. Retrying…" }
        : null);

  const sendCode = async (event?: React.FormEvent<HTMLFormElement>) => {
    event?.preventDefault();
    const isResend = !event;
    if (isResend && (busy || resending || cooldown > 0)) return;
    if (unavailable) {
      setNotice({ tone: "error", text: LOGIN_ERROR_MESSAGES.auth_unavailable });
      return;
    }
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setNotice({ tone: "error", text: "Please enter a valid work email address." });
      return;
    }
    if (isResend) {
      setResending(true);
    } else {
      setBusy(true);
    }
    setNotice(null);
    try {
      await requestPasswordReset(trimmedEmail);
      setStep("reset");
      if (isResend) {
        markSent();
      } else {
        resetCooldown();
      }
      setNotice({
        tone: "info",
        text: `If an account exists for ${trimmedEmail}, we've emailed a reset code.`,
      });
    } catch (error) {
      setNotice(noticeFromError(error));
    } finally {
      if (isResend) {
        setResending(false);
      } else {
        setBusy(false);
      }
    }
  };

  const handleReset = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (code.length < 4) {
      setNotice({ tone: "error", text: "Enter the full code from your email." });
      return;
    }
    if (password.length < minLength) {
      setNotice({ tone: "error", text: `Use at least ${minLength} characters for your new password.` });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await resetPassword({ email: trimmedEmail, code, password });
    } catch (error) {
      setBusy(false);
      setNotice(noticeFromError(error));
      return;
    }
    try {
      // Sign in with the new password and end sessions on other devices.
      const result = await passwordSignIn({ email: trimmedEmail, password, revokeOtherSessions: true });
      setPassword("");
      queryClient.clear();
      if (result.status === "signed_in") {
        router.replace(result.redirectTo);
        router.refresh();
        return;
      }
    } catch {
      /* fall through to the sign-in page */
    }
    router.replace(`/login?reset=1&email=${encodeURIComponent(trimmedEmail)}`);
  };

  return (
    <AuthSplitShell
      sectionAriaLabel="Reset your proxipilot password"
      heading={step === "email" ? "Reset your password" : "Choose a new password"}
      subheading={
        step === "email"
          ? "Enter your work email and we'll send you a reset code."
          : "Enter the code from your email and a new password. Other devices will be signed out."
      }
      showcaseAriaLabel="proxipilot B2B quotation platform preview"
      showcaseHeadline="Your central workspace for verified quotes & sales ops"
      showcasePillText="Isolated per company · Source-cited pricing"
      showcaseModes={LOGIN_SHOWCASE_MODES}
      showcaseTabListLabel="Workspace insight modes"
      showcaseLayoutNamespace="forgot-showcase"
      footerPrompt={
        <p className={styles.signupPromptRow}>
          Remembered it?
          <Link href="/login" className={styles.signupLink}>
            Back to sign in
          </Link>
        </p>
      }
    >
      {step === "email" ? (
        <motion.form
          key="email"
          className={styles.authForm}
          onSubmit={sendCode}
          noValidate
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.48, delay: 0.16, ease: EXPO_EASE }}
        >
          <EmailField
            id="forgot-email"
            value={email}
            onChange={(value) => {
              setEmail(value);
              setNotice(null);
            }}
          />
          <StatusNotice notice={effectiveNotice} />
          <button type="submit" className={styles.signInPrimaryBtn} disabled={busy || unavailable} aria-busy={busy}>
            <span>{busy ? "Sending…" : "Send reset code"}</span>
          </button>
        </motion.form>
      ) : (
        <motion.form
          key="reset"
          className={styles.authForm}
          onSubmit={handleReset}
          noValidate
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.36, ease: EXPO_EASE }}
        >
          <EmailField id="forgot-email-readonly" value={trimmedEmail} readOnly />
          <CodeField id="forgot-code" value={code} onChange={setCode} label="Reset code" />
          <PasswordField
            id="forgot-new-password"
            value={password}
            onChange={setPassword}
            placeholder="New password"
            autoComplete="new-password"
            showStrength
            minLength={minLength}
          />
          <div className={styles.optionsRow}>
            <button
              type="button"
              className={styles.forgotLinkBtn}
              disabled={busy || resending || cooldown > 0}
              onClick={() => void sendCode()}
            >
              {resending ? "Sending code…" : cooldown > 0 ? `Resend code (${cooldown}s)` : "Resend code"}
            </button>
          </div>
          <StatusNotice notice={notice} />
          <button type="submit" className={styles.signInPrimaryBtn} disabled={busy} aria-busy={busy}>
            <span>{busy ? "Updating…" : "Update password and sign in"}</span>
          </button>
        </motion.form>
      )}
    </AuthSplitShell>
  );
}
