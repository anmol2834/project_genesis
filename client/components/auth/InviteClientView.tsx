"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ArrowRight, Building2, CheckCircle2, Lock, ShieldCheck } from "lucide-react";
import { AuthSplitShell } from "./AuthSplitShell";
import {
  CodeField,
  didConfirmationSendFail,
  PasswordField,
  StatusNotice,
  noticeFromError,
  useResendCooldown,
  type Notice,
} from "./AuthFormBits";
import { GoogleBrandIcon } from "./GoogleBrandIcon";
import { LOGIN_SHOWCASE_MODES } from "./auth-data";
import { INVITATION_ERROR_MESSAGES, clearLegacyWorkspaceStorage, safeClientPath } from "./auth-messages";
import {
  acceptInvitation,
  answerSignInChallenge,
  ApiClientError,
  buildLoginUrl,
  confirmSignUp,
  logout,
  passwordSignIn,
  passwordSignUp,
  previewInvitation,
  requestPasswordReset,
  resendSignUpCode,
  resetPassword,
  type MfaChallenge,
  type PasswordSignInResult,
} from "@/lib/api/client";
import { useAuthConfig } from "./useAuthConfig";
import styles from "./AuthLayout.module.scss";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const PENDING_INVITE_STORAGE_KEY = "proxipilot_pending_invite_token";

type AccountAuthStep = "choose" | "cognito_confirm" | "cognito_reset" | "mfa_challenge";
type AccountMode = "create" | "signin";

function subscribeToHash(listener: () => void): () => void {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

function readHashToken(): string | null {
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("token");
  return fromHash && TOKEN_RE.test(fromHash) ? fromHash : null;
}

const CHALLENGE_COPY: Record<MfaChallenge, string> = {
  totp: "Enter the 6-digit code from your authenticator app.",
  sms: "Enter the code we sent by SMS.",
  email: "Enter the code we emailed you.",
  new_password: "Your administrator requires a new password before you continue.",
};

function LockedInvitedEmailField({ email }: { email: string }) {
  return (
    <div className={styles.inputGroup}>
      <label htmlFor="invite-locked-email" className={styles.srOnly}>
        Invited email address
      </label>
      <input
        id="invite-locked-email"
        name="pp_invited_address"
        type="text"
        value={email}
        readOnly
        aria-readonly="true"
        tabIndex={-1}
        autoComplete="off"
        data-lpignore="true"
        data-1p-ignore="true"
        className={`${styles.textInput} ${styles.passwordInput}`}
        style={{ opacity: 0.85, cursor: "not-allowed" }}
      />
      <span
        className={styles.passwordToggleBtn}
        title="Locked to invited email"
        aria-hidden="true"
        style={{ pointerEvents: "none" }}
      >
        <Lock size={15} />
      </span>
    </div>
  );
}

function WorkspaceContextChip({
  workspaceName,
  role,
}: {
  workspaceName: string;
  role: "admin" | "member" | null;
}) {
  return (
    <div className={styles.slugPreviewChip}>
      <span
        className={styles.slugUrlText}
        style={{ display: "inline-flex", alignItems: "center", gap: "6px" }}
      >
        <Building2 size={13} aria-hidden="true" />
        <span>
          Organization: <strong>{workspaceName}</strong>
        </span>
      </span>
      <span className={styles.slugReadyBadge}>
        {role === "admin" ? "Admin" : "Member"}
      </span>
    </div>
  );
}

/**
 * Isolated invitation landing & Cognito verification flow.
 * Security & UX guarantees:
 * 1. Never bounces through /login?returnTo=... (blocks Chrome saved Owner password autofill and URL token leaks).
 * 2. Locks the email field to the exact invited email address so the recipient cannot switch emails during invite acceptance.
 * 3. Displays the target organization name and role on every verification step.
 * 4. Uses AWS Cognito / Google as the sole verification code source (no duplicate app OTP), then joins automatically.
 */
export function InviteClientView() {
  const router = useRouter();
  const queryClient = useQueryClient();

  React.useEffect(() => {
    clearLegacyWorkspaceStorage();
    try {
      const hashToken = readHashToken();
      const saved = window.sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY);
      if (!hashToken && saved && TOKEN_RE.test(saved)) {
        window.history.replaceState(null, "", `/invite#token=${saved}`);
        window.sessionStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
        window.dispatchEvent(new HashChangeEvent("hashchange"));
      } else if (hashToken && saved) {
        window.sessionStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
      }
    } catch {
      /* sessionStorage unavailable */
    }
  }, []);

  const token = React.useSyncExternalStore(subscribeToHash, readHashToken, () => undefined);

  const preview = useQuery({
    queryKey: ["invitation-preview", token],
    queryFn: () => previewInvitation(token!),
    enabled: Boolean(token),
    retry: false,
    staleTime: 0,
  });

  const authConfig = useAuthConfig();

  const [accountMode, setAccountMode] = React.useState<AccountMode>("create");
  const [authStep, setAuthStep] = React.useState<AccountAuthStep>("choose");
  const [password, setPassword] = React.useState("");
  const [confirmPassword, setConfirmPassword] = React.useState("");
  const [pendingNewPassword, setPendingNewPassword] = React.useState("");
  const [confirmedAccountExists, setConfirmedAccountExists] = React.useState(false);
  const [cognitoCode, setCognitoCode] = React.useState("");
  const [mfaChallenge, setMfaChallenge] = React.useState<{
    challenge: MfaChallenge;
    delivery: string | null;
  } | null>(null);
  const [mfaNewPassword, setMfaNewPassword] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const { resending, setResending, cooldown, markSent, resetCooldown } = useResendCooldown();
  const [notice, setNotice] = React.useState<Notice>(null);

  const autoAcceptRef = React.useRef<string | null>(null);

  const accept = useMutation({
    mutationFn: () => acceptInvitation({ token: token! }),
    onSuccess: ({ workspace }) => {
      setPassword("");
      setConfirmPassword("");
      setMfaNewPassword("");
      void queryClient.invalidateQueries({ queryKey: ["u"] });
      router.replace(`/w/${workspace.slug}`);
    },
    onError: (err) => {
      const code = err instanceof ApiClientError ? err.code : undefined;
      setNotice({
        tone: "error",
        text:
          (code && INVITATION_ERROR_MESSAGES[code]) ||
          "We couldn't complete joining the workspace. Please try again.",
      });
    },
  });

  const caller = preview.data?.callerSession;
  const isPending = preview.data?.status === "pending";
  const invitedEmail = preview.data?.invitedEmail ?? "";
  const workspaceName = preview.data?.workspace?.name ?? null;
  const invitedRole = preview.data?.role ?? null;

  // Automatically accept and enter workspace once Cognito/Google session matches invitation email.
  React.useEffect(() => {
    if (
      token &&
      isPending &&
      caller?.matchesInvitedEmail &&
      !accept.isPending &&
      !accept.isSuccess &&
      !accept.error &&
      autoAcceptRef.current !== token
    ) {
      autoAcceptRef.current = token;
      accept.mutate();
    }
  }, [accept, caller?.matchesInvitedEmail, isPending, token]);

  const signOutCurrentSession = async () => {
    setBusy(true);
    setNotice(null);
    try {
      await logout().catch(() => undefined);
      queryClient.clear();
      await preview.refetch();
      setNotice({
        tone: "info",
        text: "Signed out of the previous account. Continue below to join.",
      });
    } finally {
      setBusy(false);
    }
  };

  const startGoogleSignIn = () => {
    if (!token) return;
    setBusy(true);
    setNotice({ tone: "info", text: "Redirecting to Google verification…" });
    try {
      window.sessionStorage.setItem(PENDING_INVITE_STORAGE_KEY, token);
    } catch {
      /* sessionStorage unavailable */
    }
    window.location.assign(
      buildLoginUrl({
        intent: "login",
        provider: "google",
        returnTo: "/invite",
        loginHint: invitedEmail || undefined,
      }),
    );
  };

  const finishPasswordAuth = async (result: PasswordSignInResult) => {
    if (result.status === "signed_in") {
      setPassword("");
      setConfirmPassword("");
      setPendingNewPassword("");
      setMfaNewPassword("");
      queryClient.clear();
      // Reserve auto-accept before refetching preview so the effect cannot double-fire accept.mutate().
      if (token) autoAcceptRef.current = token;
      const refreshed = await preview.refetch();
      if (refreshed.data?.callerSession.matchesInvitedEmail && token) {
        if (!accept.isPending && !accept.isSuccess) {
          accept.mutate();
        }
        return;
      }
      autoAcceptRef.current = null;
      if (refreshed.data && refreshed.data.callerSession.signedIn && !refreshed.data.callerSession.matchesInvitedEmail) {
        setBusy(false);
        setNotice({
          tone: "error",
          text: INVITATION_ERROR_MESSAGES.invitation_email_mismatch,
        });
        return;
      }
      router.replace(safeClientPath(result.redirectTo, "/app"));
      return;
    }
    if (result.status === "challenge") {
      setCognitoCode("");
      setMfaChallenge({ challenge: result.challenge, delivery: result.delivery });
      setAuthStep("mfa_challenge");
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
    startGoogleSignIn();
  };

  const resendVerificationCode = async () => {
    if (!invitedEmail || busy || resending || cooldown > 0) return;
    setResending(true);
    setNotice(null);
    try {
      await resendSignUpCode(invitedEmail);
      markSent();
      setNotice({ tone: "info", text: "Cognito sent a fresh verification code to your email." });
    } catch (err) {
      setNotice(noticeFromError(err));
    } finally {
      setResending(false);
    }
  };

  const startInlineReset = async (preferredPassword?: string, isResend = false) => {
    if (!invitedEmail) return;
    if (isResend && (busy || resending || cooldown > 0)) return;
    const minLength = authConfig.data?.passwordMinLength ?? 8;
    if (isResend) {
      setResending(true);
    } else {
      setBusy(true);
    }
    setNotice(null);
    try {
      await requestPasswordReset(invitedEmail);
      const nextPass =
        preferredPassword && preferredPassword.length >= minLength ? preferredPassword : "";
      setPassword(nextPass);
      setConfirmPassword(nextPass);
      setCognitoCode("");
      setAuthStep("cognito_reset");
      if (isResend) {
        markSent();
      } else {
        resetCooldown();
      }
      setNotice({
        tone: "info",
        text: `If ${invitedEmail} is already verified, Cognito sent a reset code. Haven't verified your email yet? Go back and confirm your account first.`,
      });
    } catch (err) {
      setNotice(noticeFromError(err));
    } finally {
      if (isResend) {
        setResending(false);
      } else {
        setBusy(false);
      }
    }
  };

  const handleAccountSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!invitedEmail) return;
    const minLength = authConfig.data?.passwordMinLength ?? 8;

    if (accountMode === "create") {
      if (password.length < minLength) {
        setNotice({ tone: "error", text: `Choose a password with at least ${minLength} characters.` });
        return;
      }
      if (password !== confirmPassword) {
        setNotice({ tone: "error", text: "Passwords do not match." });
        return;
      }
      setBusy(true);
      setNotice(null);
      try {
        const res = await passwordSignUp({ email: invitedEmail, password });
        setPendingNewPassword(password);
        if (res.status === "confirmed") {
          const signedIn = await passwordSignIn({ email: invitedEmail, password, returnTo: "/invite" });
          await finishPasswordAuth(signedIn);
          return;
        }
        if (!res.delivery) {
          // Account already existed in Cognito: verify whether it's already confirmed with this password,
          // unconfirmed (triggering awaited confirmation dispatch), or confirmed under a prior password.
          try {
            const signedIn = await passwordSignIn({ email: invitedEmail, password, returnTo: "/invite" });
            await finishPasswordAuth(signedIn);
            return;
          } catch (signInErr) {
            if (signInErr instanceof ApiClientError && signInErr.code === "password_reset_required") {
              await startInlineReset(password);
              return;
            }
            setAuthStep("cognito_confirm");
            setCognitoCode("");
            resetCooldown();
            if (signInErr instanceof ApiClientError && signInErr.code === "confirmation_required") {
              setNotice(
                didConfirmationSendFail(signInErr)
                  ? { tone: "error", text: signInErr.message }
                  : {
                      tone: "info",
                      text: `Cognito sent a verification code to ${invitedEmail}. Enter it below to join ${workspaceName ?? "your workspace"}.`,
                    },
              );
              return;
            }
            setNotice({
              tone: "info",
              text: `If ${invitedEmail} wasn't verified yet, Cognito sent a code to your inbox. Already have a verified account? Sign in with your existing password or reset it below.`,
            });
            return;
          }
        }
        setAuthStep("cognito_confirm");
        setCognitoCode("");
        resetCooldown();
        setNotice({
          tone: "info",
          text: `Cognito sent a verification code to ${res.delivery}. Enter it below to join ${workspaceName ?? "your workspace"}.`,
        });
      } catch (err) {
        setNotice(noticeFromError(err));
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!password) {
      setNotice({ tone: "error", text: "Enter your account password." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const signedIn = await passwordSignIn({ email: invitedEmail, password, returnTo: "/invite" });
      await finishPasswordAuth(signedIn);
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiClientError && err.code === "password_reset_required") {
        await startInlineReset();
        return;
      }
      if (err instanceof ApiClientError && err.code === "confirmation_required") {
        if (confirmedAccountExists) {
          // A confirmed Cognito account already holds this email alias; never bounce back
          // to unconfirmed shadow-user OTP verification.
          setNotice({
            tone: "error",
            text: "Incorrect password for this account. Try your existing password or reset it using a Cognito code below.",
          });
          return;
        }
        setPendingNewPassword(password);
        setAuthStep("cognito_confirm");
        setCognitoCode("");
        resetCooldown();
        setNotice(
          didConfirmationSendFail(err)
            ? { tone: "error", text: err.message }
            : { tone: "info", text: `Cognito sent a verification code to ${invitedEmail}.` },
        );
        return;
      }
      setNotice(noticeFromError(err));
    }
  };

  const handleCognitoConfirm = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!invitedEmail) return;
    if (cognitoCode.trim().length < 4) {
      setNotice({ tone: "error", text: "Enter the verification code from your Cognito email." });
      return;
    }
    setBusy(true);
    setNotice(null);
    let aliasAlreadyExists = false;
    try {
      await confirmSignUp({ email: invitedEmail, code: cognitoCode.trim() });
    } catch (err) {
      if (err instanceof ApiClientError && err.code === "account_exists") {
        // Cognito verified the emailed code and reported that an earlier confirmed Cognito
        // user already owns this email alias. Never show a dead-end "already exists" error;
        // sign in or complete an inline reset seamlessly.
        aliasAlreadyExists = true;
        setConfirmedAccountExists(true);
      } else {
        setBusy(false);
        setNotice(noticeFromError(err));
        return;
      }
    }

    const attemptedPassword = password || pendingNewPassword;
    if (!attemptedPassword) {
      setBusy(false);
      setAuthStep("choose");
      setAccountMode("signin");
      setCognitoCode("");
      setNotice({
        tone: "info",
        text: `Email verified! Sign in with your password below to join ${workspaceName ?? "this workspace"}, or reset your password with a Cognito code.`,
      });
      return;
    }

    try {
      const signedIn = await passwordSignIn({
        email: invitedEmail,
        password: attemptedPassword,
        returnTo: "/invite",
      });
      await finishPasswordAuth(signedIn);
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiClientError && err.code === "password_reset_required") {
        await startInlineReset(attemptedPassword);
        return;
      }
      if (
        err instanceof ApiClientError &&
        (err.code === "invalid_credentials" ||
          err.code === "confirmation_required" ||
          err.code === "account_exists")
      ) {
        if (aliasAlreadyExists) setConfirmedAccountExists(true);
        setPendingNewPassword(attemptedPassword);
        setAuthStep("choose");
        setAccountMode("signin");
        setPassword("");
        setConfirmPassword("");
        setCognitoCode("");
        setNotice({
          tone: "info",
          text: `Email verified! Enter your existing password below to join ${workspaceName ?? "your workspace"}, or click "Use my new password (send reset code)" below.`,
        });
        return;
      }
      setNotice(noticeFromError(err));
    }
  };

  const handleCognitoReset = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!invitedEmail) return;
    const minLength = authConfig.data?.passwordMinLength ?? 8;
    if (cognitoCode.trim().length < 4) {
      setNotice({ tone: "error", text: "Enter the reset code from your Cognito email." });
      return;
    }
    if (password.length < minLength) {
      setNotice({ tone: "error", text: `Choose a password with at least ${minLength} characters.` });
      return;
    }
    if (password !== confirmPassword) {
      setNotice({ tone: "error", text: "Passwords do not match." });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      await resetPassword({ email: invitedEmail, code: cognitoCode.trim(), password });
    } catch (err) {
      setBusy(false);
      setNotice(noticeFromError(err));
      return;
    }

    try {
      const signedIn = await passwordSignIn({ email: invitedEmail, password, returnTo: "/invite" });
      await finishPasswordAuth(signedIn);
    } catch (err) {
      setBusy(false);
      setNotice(noticeFromError(err));
    }
  };

  const handleMfaSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!mfaChallenge) return;
    const isNewPw = mfaChallenge.challenge === "new_password";
    if (isNewPw ? mfaNewPassword.length < (authConfig.data?.passwordMinLength ?? 8) : cognitoCode.trim().length < 4) {
      setNotice({
        tone: "error",
        text: isNewPw ? "Choose a stronger password." : "Enter the full verification code.",
      });
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      const res = await answerSignInChallenge(
        isNewPw ? { newPassword: mfaNewPassword } : { code: cognitoCode.trim() },
      );
      await finishPasswordAuth(res);
    } catch (err) {
      setBusy(false);
      if (err instanceof ApiClientError && err.code === "challenge_expired") {
        setAuthStep("choose");
        setMfaChallenge(null);
      }
      setNotice(noticeFromError(err));
    }
  };

  const errorCode =
    (accept.error instanceof ApiClientError && accept.error.code) ||
    (preview.error instanceof ApiClientError && preview.error.code) ||
    (preview.isError ? "invitation_unavailable" : undefined) ||
    (token === null ? "invitation_invalid" : undefined) ||
    (preview.data && preview.data.status !== "pending"
      ? `invitation_${preview.data.status === "accepted" ? "used" : preview.data.status}`
      : undefined);

  const heading = workspaceName ? `Join ${workspaceName}` : "Workspace invitation";
  const subheading = errorCode
    ? "Check your invitation status below."
    : workspaceName
      ? `You were invited to join ${workspaceName} as ${invitedRole === "admin" ? "an Admin" : "a Member"}. Set up your access below.`
      : "Checking your invitation…";

  const { passwordMode, googleEnabled, configUnreachable, passwordMinLength: inviteMinLength } = authConfig;
  const effectiveNotice: Notice =
    notice ??
    (configUnreachable
      ? { tone: "error", text: "Sign-in service is temporarily unreachable. Retrying…" }
      : !passwordMode && !googleEnabled
        ? { tone: "error", text: "Sign-in is temporarily unavailable. Please try again in a moment." }
        : null);
  const wrongAccountSignedIn = Boolean(caller?.signedIn && !caller.matchesInvitedEmail);

  return (
    <AuthSplitShell
      sectionAriaLabel="Verify and accept workspace invitation"
      heading={heading}
      subheading={subheading}
      showcaseAriaLabel="proxipilot workspace preview"
      showcaseHeadline="Your central workspace for verified quotes & sales ops"
      showcasePillText="Email-locked · Cognito & Google verified"
      showcaseModes={LOGIN_SHOWCASE_MODES}
      showcaseTabListLabel="Workspace insight modes"
      showcaseLayoutNamespace="invite-showcase"
      footerPrompt={null}
    >
      <div className={styles.authForm}>
        {token === undefined || (Boolean(token) && preview.isLoading) ? (
          <div role="status" className={`${styles.statusNoticeBox} ${styles.statusNoticeInfo}`}>
            <ShieldCheck size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
            <span>Checking your invitation…</span>
          </div>
        ) : null}

        {errorCode ? (
          <>
            <div role="alert" className={`${styles.statusNoticeBox} ${styles.statusNoticeError}`}>
              <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              <span>
                {INVITATION_ERROR_MESSAGES[errorCode] ??
                  (accept.error ? "We couldn't accept the invitation. Please try again." : "This invitation can't be used.")}
              </span>
            </div>
            {preview.isError && errorCode === "invitation_unavailable" ? (
              <button type="button" className={styles.signInPrimaryBtn} onClick={() => void preview.refetch()}>
                <span>Try again</span>
              </button>
            ) : null}
            {wrongAccountSignedIn ? (
              <button type="button" className={styles.googleBtn} disabled={busy} onClick={() => void signOutCurrentSession()}>
                <span>Sign out ({caller?.email}) &amp; switch account</span>
              </button>
            ) : null}
            <Link href={caller?.signedIn ? "/app" : "/login"} className={styles.googleBtn}>
              <span>{caller?.signedIn ? "Go to my workspaces" : "Sign in"}</span>
            </Link>
          </>
        ) : null}

        {/* Different user (such as Owner) signed in on same browser */}
        {!errorCode && isPending && wrongAccountSignedIn ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {workspaceName ? <WorkspaceContextChip workspaceName={workspaceName} role={invitedRole} /> : null}
            <div role="alert" className={`${styles.statusNoticeBox} ${styles.statusNoticeError}`}>
              <ShieldCheck size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              <span>
                Signed in as <strong>{caller?.email}</strong>. Sign out first to continue with <strong>{invitedEmail}</strong>.
              </span>
            </div>
            <button
              type="button"
              className={styles.signInPrimaryBtn}
              disabled={busy}
              onClick={() => void signOutCurrentSession()}
            >
              <span>{busy ? "Signing out…" : "Sign Out & Continue"}</span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Matching verified Cognito/Google user -> auto-joining */}
        {!errorCode && isPending && caller?.matchesInvitedEmail ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {workspaceName ? <WorkspaceContextChip workspaceName={workspaceName} role={invitedRole} /> : null}
            <div role="status" className={`${styles.statusNoticeBox} ${styles.statusNoticeInfo}`}>
              <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              <span>
                {accept.isPending || accept.isSuccess
                  ? `Adding ${caller.email} to ${workspaceName ?? "workspace"}…`
                  : `Verified ${caller.email} for ${workspaceName ?? "workspace"}.`}
              </span>
            </div>
            <StatusNotice notice={notice} />
            <button
              type="button"
              className={styles.signInPrimaryBtn}
              disabled={accept.isPending || accept.isSuccess}
              onClick={() => accept.mutate()}
            >
              <span>{accept.isPending || accept.isSuccess ? "Joining workspace…" : "Join Workspace"}</span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </div>
        ) : null}

        {/* Signed out -> Locked email + Organization display + Cognito / Google setup */}
        {!errorCode && isPending && !wrongAccountSignedIn && !caller?.matchesInvitedEmail && invitedEmail ? (
          authStep === "choose" ? (
            <form onSubmit={handleAccountSubmit} className={styles.authForm} noValidate>
              {workspaceName ? <WorkspaceContextChip workspaceName={workspaceName} role={invitedRole} /> : null}

              {googleEnabled ? (
                <button
                  type="button"
                  onClick={startGoogleSignIn}
                  className={styles.googleBtn}
                  disabled={busy}
                >
                  <GoogleBrandIcon />
                  <span>Continue with Google</span>
                </button>
              ) : null}

              {passwordMode ? (
                <>
                  <LockedInvitedEmailField email={invitedEmail} />

                  {accountMode === "create" ? (
                    <>
                      <PasswordField
                        id="invite-new-password"
                        name="invite_new_secret"
                        value={password}
                        onChange={(val) => {
                          setPassword(val);
                          setNotice(null);
                        }}
                        placeholder="Create your personal password"
                        autoComplete="new-password"
                        preventAutofill
                        showStrength
                        minLength={inviteMinLength}
                      />
                      <PasswordField
                        id="invite-confirm-password"
                        name="invite_confirm_secret"
                        value={confirmPassword}
                        onChange={(val) => {
                          setConfirmPassword(val);
                          setNotice(null);
                        }}
                        placeholder="Confirm your password"
                        autoComplete="new-password"
                        preventAutofill
                      />
                    </>
                  ) : (
                    <>
                      <PasswordField
                        id="invite-existing-password"
                        name="invite_member_passphrase"
                        value={password}
                        onChange={(val) => {
                          setPassword(val);
                          setNotice(null);
                        }}
                        placeholder="Enter your account password"
                        autoComplete="off"
                        preventAutofill
                      />
                      <div className={styles.optionsRow}>
                        <button
                          type="button"
                          onClick={() => void startInlineReset()}
                          disabled={busy}
                          className={styles.forgotLinkBtn}
                        >
                          Forgot password?
                        </button>
                      </div>
                    </>
                  )}

                  <StatusNotice notice={effectiveNotice} />

                  <button type="submit" className={styles.signInPrimaryBtn} disabled={busy}>
                    <span>
                      {busy
                        ? "Connecting to Cognito…"
                        : accountMode === "create"
                          ? "Create Account & Continue"
                          : "Sign In & Join Workspace"}
                    </span>
                    <ArrowRight size={15} aria-hidden="true" />
                  </button>

                  {accountMode === "signin" && pendingNewPassword ? (
                    <button
                      type="button"
                      className={styles.googleBtn}
                      disabled={busy}
                      onClick={() => void startInlineReset(pendingNewPassword)}
                    >
                      <span>Use my new password (send reset code)</span>
                    </button>
                  ) : null}

                  <div className={styles.optionsRow} style={{ justifyContent: "center" }}>
                    {accountMode === "create" ? (
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMode("signin");
                          setPassword("");
                          setConfirmPassword("");
                          setNotice(null);
                        }}
                        className={styles.forgotLinkBtn}
                      >
                        Existing member? Sign in
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMode("create");
                          setPassword("");
                          setConfirmPassword("");
                          setNotice(null);
                        }}
                        className={styles.forgotLinkBtn}
                      >
                        Create password instead
                      </button>
                    )}
                  </div>
                </>
              ) : (
                <StatusNotice notice={effectiveNotice} />
              )}
            </form>
          ) : authStep === "cognito_confirm" ? (
            <form onSubmit={handleCognitoConfirm} className={styles.authForm} noValidate>
              {workspaceName ? <WorkspaceContextChip workspaceName={workspaceName} role={invitedRole} /> : null}
              <LockedInvitedEmailField email={invitedEmail} />
              <CodeField
                id="invite-cognito-confirm-code"
                value={cognitoCode}
                onChange={(val) => {
                  setCognitoCode(val);
                  setNotice(null);
                }}
                label="Cognito verification code"
              />
              <div className={styles.optionsRow}>
                <button
                  type="button"
                  className={styles.forgotLinkBtn}
                  disabled={busy || resending || cooldown > 0}
                  onClick={() => void resendVerificationCode()}
                >
                  {resending
                    ? "Sending code…"
                    : cooldown > 0
                      ? `Resend Cognito code (${cooldown}s)`
                      : "Resend Cognito code"}
                </button>
                <button
                  type="button"
                  className={styles.forgotLinkBtn}
                  disabled={busy || resending}
                  onClick={() => void startInlineReset(password || pendingNewPassword)}
                >
                  Reset password
                </button>
                <button
                  type="button"
                  className={styles.forgotLinkBtn}
                  onClick={() => {
                    setAuthStep("choose");
                    setAccountMode("signin");
                    setPassword("");
                    setConfirmPassword("");
                    setCognitoCode("");
                    setNotice(null);
                  }}
                >
                  Existing member? Sign in
                </button>
              </div>
              <StatusNotice notice={notice} />
              <button type="submit" className={styles.signInPrimaryBtn} disabled={busy}>
                <span>{busy ? "Verifying & joining…" : "Verify & Join Workspace"}</span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </form>
          ) : authStep === "cognito_reset" ? (
            <form onSubmit={handleCognitoReset} className={styles.authForm} noValidate>
              {workspaceName ? <WorkspaceContextChip workspaceName={workspaceName} role={invitedRole} /> : null}
              <LockedInvitedEmailField email={invitedEmail} />
              <CodeField
                id="invite-cognito-reset-code"
                value={cognitoCode}
                onChange={(val) => {
                  setCognitoCode(val);
                  setNotice(null);
                }}
                label="Cognito reset code"
              />
              <PasswordField
                id="invite-reset-new-password"
                name="invite_reset_new_secret"
                value={password}
                onChange={(val) => {
                  setPassword(val);
                  setNotice(null);
                }}
                placeholder="New password"
                autoComplete="new-password"
                preventAutofill
                showStrength
                minLength={authConfig.data?.passwordMinLength ?? 8}
              />
              <PasswordField
                id="invite-reset-confirm-password"
                name="invite_reset_confirm_secret"
                value={confirmPassword}
                onChange={(val) => {
                  setConfirmPassword(val);
                  setNotice(null);
                }}
                placeholder="Confirm new password"
                autoComplete="new-password"
                preventAutofill
              />
              <div className={styles.optionsRow}>
                <button
                  type="button"
                  className={styles.forgotLinkBtn}
                  disabled={busy || resending || cooldown > 0}
                  onClick={() => void startInlineReset(password || pendingNewPassword, true)}
                >
                  {resending ? "Sending code…" : cooldown > 0 ? `Resend reset code (${cooldown}s)` : "Resend reset code"}
                </button>
                <button
                  type="button"
                  className={styles.forgotLinkBtn}
                  disabled={busy}
                  onClick={() => {
                    setAuthStep("choose");
                    setAccountMode("signin");
                    setPassword("");
                    setConfirmPassword("");
                    setCognitoCode("");
                    setNotice(null);
                  }}
                >
                  Existing member? Sign in
                </button>
              </div>
              <StatusNotice notice={notice} />
              <button type="submit" className={styles.signInPrimaryBtn} disabled={busy}>
                <span>{busy ? "Updating & joining…" : "Set Password & Join Workspace"}</span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </form>
          ) : (
            <form onSubmit={handleMfaSubmit} className={styles.authForm} noValidate>
              {workspaceName ? <WorkspaceContextChip workspaceName={workspaceName} role={invitedRole} /> : null}
              <LockedInvitedEmailField email={invitedEmail} />
              <div className={`${styles.statusNoticeBox} ${styles.statusNoticeInfo}`}>
                <ShieldCheck size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
                <span>
                  {mfaChallenge
                    ? mfaChallenge.delivery
                      ? `${CHALLENGE_COPY[mfaChallenge.challenge]} (${mfaChallenge.delivery})`
                      : CHALLENGE_COPY[mfaChallenge.challenge]
                    : "Complete Cognito verification."}
                </span>
              </div>
              {mfaChallenge?.challenge === "new_password" ? (
                <PasswordField
                  id="invite-mfa-new-password"
                  value={mfaNewPassword}
                  onChange={setMfaNewPassword}
                  placeholder="New password"
                  autoComplete="new-password"
                  preventAutofill
                  showStrength
                  minLength={authConfig.data?.passwordMinLength ?? 8}
                />
              ) : (
                <CodeField
                  id="invite-mfa-code"
                  value={cognitoCode}
                  onChange={setCognitoCode}
                  label="6-digit verification code"
                />
              )}
              <StatusNotice notice={notice} />
              <button type="submit" className={styles.signInPrimaryBtn} disabled={busy}>
                <span>{busy ? "Joining…" : "Continue & Join Workspace"}</span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </form>
          )
        ) : null}
      </div>
    </AuthSplitShell>
  );
}
