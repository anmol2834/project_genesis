"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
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
  type Notice,
} from "./AuthFormBits";
import { GoogleBrandIcon } from "./GoogleBrandIcon";
import { SIGNUP_SHOWCASE_MODES, toWorkspaceSlug } from "./auth-data";
import { LOGIN_ERROR_MESSAGES, safeClientPath } from "./auth-messages";
import {
  buildLoginUrl,
  confirmSignUp,
  fetchAuthConfig,
  passwordSignIn,
  passwordSignUp,
  resendSignUpCode,
} from "@/lib/api/client";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import { openOrCreateWorkspace } from "./workspace-setup";
import styles from "./AuthLayout.module.scss";

/**
 * Account creation. With password sign-up enabled the account is created in
 * the Cognito user pool from this form (Cognito emails a verification code);
 * Google sign-up goes through the provider redirect. The organization itself
 * is created right after a verified password sign-in from the company name
 * entered here (Google sign-up finishes on the onboarding step, which creates
 * it automatically).
 */
export function SignupClientView() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  // An invite (or other deep link) brings its own destination; no new org needed.
  const explicitReturn = searchParams.get("returnTo");
  const joiningExisting = Boolean(explicitReturn);

  const [step, setStep] = React.useState<"details" | "verify">("details");
  const [fullName, setFullName] = React.useState("");
  const [companyName, setCompanyName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [code, setCode] = React.useState("");
  const [agreedTerms, setAgreedTerms] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [notice, setNotice] = React.useState<Notice>(null);

  const config = useQuery({
    queryKey: workspaceQueryKeys.authConfig(),
    queryFn: fetchAuthConfig,
    staleTime: 5 * 60_000,
  });
  const authUnavailable = config.isError || (config.data && !config.data.oidcEnabled);
  const passwordMode = Boolean(config.data?.passwordEnabled);
  const minLength = config.data?.passwordMinLength ?? 8;
  const workspaceSlug = toWorkspaceSlug(companyName);
  const trimmedEmail = email.trim().toLowerCase();

  /** Fallback destination; `auto` lets onboarding finish without another click. */
  const destination = (auto = false) => {
    if (joiningExisting) return safeClientPath(explicitReturn);
    const onboarding = new URLSearchParams();
    if (companyName.trim()) onboarding.set("company", companyName.trim());
    if (fullName.trim()) onboarding.set("name", fullName.trim());
    if (auto && companyName.trim()) onboarding.set("auto", "1");
    return `/onboarding${onboarding.size ? `?${onboarding.toString()}` : ""}`;
  };

  const validateCommon = (): boolean => {
    if (authUnavailable) {
      setNotice({ tone: "error", text: LOGIN_ERROR_MESSAGES.auth_unavailable });
      return false;
    }
    if (!joiningExisting && !companyName.trim()) {
      setNotice({ tone: "error", text: "Please enter your company or team workspace name." });
      return false;
    }
    if (!agreedTerms) {
      setNotice({ tone: "error", text: "Please agree to the proxipilot Terms and Privacy Policy to continue." });
      return false;
    }
    return true;
  };

  const continueWithProvider = (provider?: "google") => {
    if (!validateCommon()) return;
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
      // The company and name are already known: create (or open) the
      // workspace now instead of asking for them again on another page.
      setNotice({ tone: "info", text: "Account ready. Opening your workspace…" });
      let target: string;
      try {
        target = await openOrCreateWorkspace({ company: companyName, displayName: fullName });
      } catch {
        target = destination(); // onboarding, prefilled, explains any problem
      }
      router.replace(target);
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
    if (!fullName.trim()) {
      setNotice({ tone: "error", text: "Please enter your full name." });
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
      const result = await passwordSignUp({ email: trimmedEmail, password, name: fullName.trim() });
      if (result.status === "confirmed") {
        await signIn();
        return;
      }
      setStep("verify");
      setCode("");
      setNotice({
        tone: "info",
        text: `We sent a verification code to ${result.delivery ?? trimmedEmail}. If you already have an account, sign in instead.`,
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
      await signIn();
    } catch (error) {
      setBusy(false);
      setNotice(noticeFromError(error));
    }
  };

  const resend = async () => {
    setNotice(null);
    try {
      await resendSignUpCode(trimmedEmail);
      setNotice({ tone: "info", text: "A new code is on its way. Check your inbox and spam folder." });
    } catch (error) {
      setNotice(noticeFromError(error));
    }
  };

  const loginHref = explicitReturn
    ? `/login?returnTo=${encodeURIComponent(safeClientPath(explicitReturn))}`
    : "/login";

  return (
    <AuthSplitShell
      sectionAriaLabel="Create a proxipilot workspace"
      heading={step === "verify" ? "Verify your email" : joiningExisting ? "Create your account" : "Create your workspace"}
      subheading={
        step === "verify"
          ? "Enter the code we emailed you to activate your account."
          : joiningExisting
            ? "Create your account to join the workspace you were invited to"
            : "Start quoting from approved rates & policies in proxipilot"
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
          <div className={styles.twoColFieldRow}>
            <div className={styles.inputGroup}>
              <label htmlFor="signup-name" className={styles.srOnly}>
                Full name
              </label>
              <input
                id="signup-name"
                type="text"
                autoComplete="name"
                placeholder="Full name"
                value={fullName}
                maxLength={120}
                onChange={(e) => {
                  setFullName(e.target.value);
                  setNotice(null);
                }}
                className={styles.textInput}
              />
            </div>

            <div className={styles.inputGroup}>
              <label htmlFor="signup-company" className={styles.srOnly}>
                Company name
              </label>
              <input
                id="signup-company"
                type="text"
                autoComplete="organization"
                placeholder={joiningExisting ? "Company name (optional)" : "Company name"}
                value={companyName}
                maxLength={120}
                onChange={(e) => {
                  setCompanyName(e.target.value);
                  setNotice(null);
                }}
                className={styles.textInput}
              />
            </div>
          </div>

          <AnimatePresence initial={false}>
            {workspaceSlug ? (
              <motion.div
                key="workspace-slug-preview"
                initial={{ opacity: 0, y: -6, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -6, scale: 0.98 }}
                transition={{ duration: 0.22, ease: EXPO_EASE }}
                className={styles.slugPreviewChip}
              >
                <span className={styles.slugUrlText}>
                  proxipilot.com/w/<strong>{workspaceSlug}</strong>
                </span>
                <span className={styles.slugReadyBadge}>
                  <span className={styles.slugDot} aria-hidden="true" />
                  <span>Isolated</span>
                </span>
              </motion.div>
            ) : null}
          </AnimatePresence>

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

          <StatusNotice notice={notice} />

          <button
            type="submit"
            className={styles.signInPrimaryBtn}
            disabled={busy || config.isPending}
            aria-busy={busy}
          >
            <span>
              {busy ? "Creating account…" : joiningExisting ? "Create account" : "Create workspace"}
            </span>
            <ArrowRight size={15} aria-hidden="true" />
          </button>

          {config.data?.googleEnabled ? (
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
            <button type="button" className={styles.forgotLinkBtn} onClick={() => void resend()}>
              Resend code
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
