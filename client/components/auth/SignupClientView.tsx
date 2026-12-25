"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { motion } from "motion/react";
import { ArrowRight } from "lucide-react";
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
import { GoogleBrandIcon } from "./GoogleBrandIcon";
import { SIGNUP_SHOWCASE_MODES } from "./auth-data";
import { LOGIN_ERROR_MESSAGES, safeClientPath } from "./auth-messages";
import {
  ApiClientError,
  buildLoginUrl,
  confirmSignUp,
  passwordSignIn,
  passwordSignUp,
  resendSignUpCode,
} from "@/lib/api/client";
import { useAuthConfig } from "./useAuthConfig";
import { postSignInPath } from "./workspace-setup";
import styles from "./AuthLayout.module.scss";

/**
 * Account creation: email + password only (or Google). Cognito emails a
 * verification code; once verified the user is signed in and lands on
 * "Create your workspace" (/onboarding), which collects their name, the
 * company and whether it is product- or service-based. Users who already
 * belong to a workspace, or arrive from an invitation, skip that step.
 */
export function SignupClientView() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  // An invite (or other deep link) brings its own destination; no new org needed.
  const explicitReturn = searchParams.get("returnTo");
  const joiningExisting = Boolean(explicitReturn);

  const [step, setStep] = React.useState<"details" | "verify">("details");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [agreedTerms, setAgreedTerms] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const { resending, setResending, cooldown, markSent, resetCooldown } = useResendCooldown();
  const [notice, setNotice] = React.useState<Notice>(null);

  const config = useAuthConfig();
  const {
    authUnavailable,
    passwordMode,
    googleEnabled,
    configUnreachable,
    passwordMinLength: minLength,
  } = config;
  const trimmedEmail = email.trim().toLowerCase();
  const effectiveNotice: Notice =
    notice ??
    (authUnavailable
      ? { tone: "error", text: LOGIN_ERROR_MESSAGES.auth_unavailable }
      : configUnreachable
        ? { tone: "error", text: "Sign-in service is temporarily unreachable. Retrying…" }
        : null);

  /** Invitations bring their own destination; everyone else sets up a workspace next. */
  const destination = (fromProvider = false) =>
    joiningExisting ? safeClientPath(explicitReturn) : fromProvider ? "/onboarding?from=signup" : "/onboarding";

  const validateTerms = (): boolean => {
    if (!agreedTerms) {
      setNotice({ tone: "error", text: "Please agree to the proxipilot Terms and Privacy Policy to continue." });
      return false;
    }
    return true;
  };

  const validateCommon = (forProvider = false): boolean => {
    if (authUnavailable || (forProvider && config.data && !config.data.oidcEnabled)) {
      setNotice({ tone: "error", text: LOGIN_ERROR_MESSAGES.auth_unavailable });
      return false;
    }
    return validateTerms();
  };

  const continueWithProvider = (provider?: "google") => {
    if (!validateCommon(true)) return;
    if (!provider && !EMAIL_PATTERN.test(trimmedEmail)) {
      setNotice({ tone: "error", text: "Please enter a valid work email address." });
      return;
    }
    setBusy(true);
    setNotice({ tone: "info", text: provider === "google" ? "Redirecting to Google…" : "Redirecting to secure account creation…" });
    window.location.assign(
      buildLoginUrl({
        intent: "signup",
        returnTo: destination(true),
        provider,
        loginHint: EMAIL_PATTERN.test(trimmedEmail) ? trimmedEmail : undefined,
      }),
    );
  };

  const signIn = async () => {
    const result = await passwordSignIn({ email: trimmedEmail, password, returnTo: destination() });
    if (result.status === "signed_in") {
      setPassword("");
      queryClient.clear();
      if (joiningExisting) {
        router.replace(safeClientPath(result.redirectTo, destination()));
        return;
      }
      setNotice({ tone: "info", text: "Email verified. Let's set up your workspace…" });
      router.replace(await postSignInPath());
      return;
    }
    // MFA or other extra steps: finish on the sign-in page.
    router.replace(`/login?email=${encodeURIComponent(trimmedEmail)}&returnTo=${encodeURIComponent(destination())}`);
  };

  const handleDetails = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!passwordMode) {
      continueWithProvider();
      return;
    }
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setNotice({ tone: "error", text: "Please enter a valid work email address." });
      return;
    }
    if (password.length < minLength) {
      setNotice({ tone: "error", text: `Use at least ${minLength} characters for your password.` });
      return;
    }
    if (!validateCommon()) return;

    setBusy(true);
    setNotice(null);
    try {
      const result = await passwordSignUp({ email: trimmedEmail, password });
      if (result.status === "confirmed") {
        await signIn();
        return;
      }
      setStep("verify");
      setCode("");
      resetCooldown();
      setNotice({
        tone: "info",
        text: result.delivery
          ? `We sent a verification code to ${result.delivery}.`
          : `If ${trimmedEmail} needs verification, we sent a code to your inbox. Already have an account? Sign in instead.`,
      });
    } catch (error) {
      setNotice(noticeFromError(error));
    } finally {
      setBusy(false);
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
        setPassword("");
        router.replace(`/login?email=${encodeURIComponent(trimmedEmail)}&exists=1`);
        return;
      }
      setNotice(noticeFromError(error));
      return;
    }
    try {
      await signIn();
    } catch (error) {
      setBusy(false);
      if (error instanceof ApiClientError && error.code === "password_reset_required") {
        setPassword("");
        router.replace(`/forgot-password?email=${encodeURIComponent(trimmedEmail)}&required=1`);
        return;
      }
      if (error instanceof ApiClientError && error.code === "invalid_credentials") {
        // An unconfirmed account existed earlier with a different password and is now verified.
        setPassword("");
        router.replace(`/login?email=${encodeURIComponent(trimmedEmail)}&verified=1`);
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

  const loginHref = explicitReturn
    ? `/login?returnTo=${encodeURIComponent(safeClientPath(explicitReturn))}`
    : "/login";

  return (
    <AuthSplitShell
      sectionAriaLabel="Create a proxipilot workspace"
      heading={step === "verify" ? "Verify your email" : "Create your account"}
      subheading={
        step === "verify"
          ? "Enter the code we emailed you to activate your account."
          : joiningExisting
            ? "Create your account to join the workspace you were invited to"
            : "Just your email and a password. You'll set up your company workspace next."
      }
      showcaseAriaLabel="proxipilot workspace setup preview"
      showcaseHeadline="Go from scattered rate sheets to verified quotes in minutes"
      showcasePillText="Zero manual formatting · Dedicated company index"
      showcaseModes={SIGNUP_SHOWCASE_MODES}
      showcaseTabListLabel="Workspace onboarding preview steps"
      showcaseLayoutNamespace="signup-showcase"
      footerPrompt={
        <p className={styles.signupPromptRow}>
          Already have an account?
          <Link href={loginHref} className={styles.signupLink}>
            Sign in
          </Link>
        </p>
      }
    >
      {step === "details" ? (
        <motion.form
          key="details"
          className={styles.authForm}
          onSubmit={handleDetails}
          noValidate
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.48, delay: 0.16, ease: EXPO_EASE }}
        >
          <EmailField
            id="signup-email"
            value={email}
            onChange={(value) => {
              setEmail(value);
              setNotice(null);
            }}
          />

          {passwordMode ? (
            <PasswordField
              id="signup-password"
              value={password}
              onChange={(value) => {
                setPassword(value);
                setNotice(null);
              }}
              placeholder="Create password"
              autoComplete="new-password"
              showStrength
              minLength={minLength}
            />
          ) : null}

          <div className={styles.optionsRow}>
            <label className={styles.checkboxLabel}>
              <input
                type="checkbox"
                checked={agreedTerms}
                onChange={(e) => {
                  setAgreedTerms(e.target.checked);
                  setNotice(null);
                }}
                className={styles.checkboxInput}
              />
              <span>
                I agree to proxipilot{" "}
                <Link href="/terms-of-service" prefetch={false} className={styles.inlinePolicyLink}>
                  Terms
                </Link>{" "}
                &amp;{" "}
                <Link href="/privacy-policy" prefetch={false} className={styles.inlinePolicyLink}>
                  Privacy
                </Link>
              </span>
            </label>
          </div>

          <StatusNotice notice={effectiveNotice} />

          <button
            type="submit"
            className={styles.signInPrimaryBtn}
            disabled={busy || authUnavailable}
            aria-busy={busy}
          >
            <span>
              {busy ? "Creating account…" : "Create account"}
            </span>
            <ArrowRight size={15} aria-hidden="true" />
          </button>

          {googleEnabled ? (
            <button
              type="button"
              onClick={() => continueWithProvider("google")}
              className={styles.googleBtn}
              disabled={busy}
            >
              <GoogleBrandIcon />
              <span>Sign up with Google</span>
            </button>
          ) : null}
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
          <EmailField id="signup-verify-email" value={trimmedEmail} readOnly />
          <CodeField id="signup-verify-code" value={code} onChange={setCode} />
          <div className={styles.optionsRow}>
            <button
              type="button"
              className={styles.forgotLinkBtn}
              disabled={busy || resending || cooldown > 0}
              onClick={() => void resend()}
            >
              {resending ? "Sending code…" : cooldown > 0 ? `Resend code (${cooldown}s)` : "Resend code"}
            </button>
            <button
              type="button"
              className={styles.forgotLinkBtn}
              onClick={() => {
                setStep("details");
                setNotice(null);
              }}
            >
              Change email
            </button>
          </div>
          <StatusNotice notice={notice} />
          <button type="submit" className={styles.signInPrimaryBtn} disabled={busy} aria-busy={busy}>
            <span>{busy ? "Verifying…" : "Verify and continue"}</span>
            <ArrowRight size={15} aria-hidden="true" />
          </button>
        </motion.form>
      )}
    </AuthSplitShell>
  );
}
