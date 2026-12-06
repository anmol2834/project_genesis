"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, ArrowRight, CheckCircle2 } from "lucide-react";
import { AuthSplitShell } from "./AuthSplitShell";
import { SIGNUP_SHOWCASE_MODES, toWorkspaceSlug } from "./auth-data";
import { INVITATION_ERROR_MESSAGES } from "./auth-messages";
import {
  acceptInvitation,
  ApiClientError,
  buildLoginUrl,
  createWorkspace,
  fetchMyInvitations,
  type SessionUser,
} from "@/lib/api/client";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import { clearOnboardingAttempt, onboardingAttemptKey, openOrCreateWorkspace } from "./workspace-setup";
import styles from "./AuthLayout.module.scss";

const EXPO_EASE = [0.16, 1, 0.3, 1] as const;

export function OnboardingClientView({ user }: { user: SessionUser }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const [companyName, setCompanyName] = React.useState(searchParams.get("company") ?? "");
  const [fullName, setFullName] = React.useState(searchParams.get("name") ?? user.displayName ?? "");
  const [notice, setNotice] = React.useState<{ tone: "error" | "info"; text: string } | null>(null);

  const invitations = useQuery({
    queryKey: workspaceQueryKeys.myInvitations(user.id),
    queryFn: fetchMyInvitations,
  });

  const onAuthError = (error: unknown) => {
    if (error instanceof ApiClientError && error.status === 401) {
      window.location.assign(buildLoginUrl({ returnTo: "/onboarding" }));
      return true;
    }
    return false;
  };

  const create = useMutation({
    mutationFn: () =>
      createWorkspace({
        name: companyName.trim(),
        idempotencyKey: onboardingAttemptKey(),
        displayName: fullName.trim() || undefined,
      }),
    onSuccess: ({ workspace }) => {
      clearOnboardingAttempt();
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.myWorkspaces(user.id) });
      setNotice({ tone: "info", text: `Opening proxipilot.com/w/${workspace.slug}…` });
      router.replace(`/w/${workspace.slug}`);
    },
    onError: (error) => {
      if (onAuthError(error)) return;
      setNotice({
        tone: "error",
        text:
          error instanceof ApiClientError && error.code === "slug_unavailable"
            ? "We couldn't reserve a URL for that name. Try a slightly different company name."
            : error instanceof ApiClientError && error.status < 500
              ? error.message
              : "We couldn't create the workspace right now. Your progress is safe; try again.",
      });
    },
  });

  const accept = useMutation({
    mutationFn: (invitationId: string) => acceptInvitation({ invitationId }),
    onSuccess: ({ workspace }) => router.replace(`/w/${workspace.slug}`),
    onError: (error) => {
      if (onAuthError(error)) return;
      setNotice({
        tone: "error",
        text:
          (error instanceof ApiClientError && error.code && INVITATION_ERROR_MESSAGES[error.code]) ||
          "We couldn't accept that invitation. Please try again.",
      });
      void invitations.refetch();
    },
  });

  // Arriving from sign-up (e.g. Google) with the company already chosen:
  // finish automatically unless there are invitations to choose from.
  const autoRequested = searchParams.get("auto") === "1";
  const autoStarted = React.useRef(false);
  const autoCreate = useMutation({
    mutationFn: () => openOrCreateWorkspace({ company: companyName, displayName: fullName }),
    onSuccess: (target) => {
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.myWorkspaces(user.id) });
      router.replace(target);
    },
    onError: (error) => {
      if (onAuthError(error)) return;
      setNotice({
        tone: "error",
        text:
          error instanceof ApiClientError && error.code === "slug_unavailable"
            ? "We couldn't reserve a URL for that name. Try a slightly different company name."
            : "We couldn't create the workspace automatically. Check the name and try again.",
      });
    },
  });
  const { mutate: startAutoCreate } = autoCreate;
  const autoReady =
    autoRequested && companyName.trim().length >= 2 && invitations.isSuccess && invitations.data.length === 0;
  React.useEffect(() => {
    if (!autoReady || autoStarted.current) return;
    autoStarted.current = true;
    startAutoCreate();
  }, [autoReady, startAutoCreate]);
  const autoRunning = autoCreate.isPending || autoCreate.isSuccess;
  const shownNotice = autoRunning ? { tone: "info" as const, text: "Setting up your workspace…" } : notice;

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (companyName.trim().length < 2) {
      setNotice({ tone: "error", text: "Please enter your company or team workspace name." });
      return;
    }
    create.mutate();
  };

  const slug = toWorkspaceSlug(companyName);
  const pending = invitations.data ?? [];

  return (
    <AuthSplitShell
      sectionAriaLabel="Set up your organization"
      heading={pending.length > 0 ? "Join or create a workspace" : "Create your workspace"}
      subheading={`Signed in as ${user.email ?? "your account"}. Each organization is fully isolated.`}
      showcaseAriaLabel="proxipilot workspace setup preview"
      showcaseHeadline="Go from scattered rate sheets to verified quotes in minutes"
      showcasePillText="Zero manual formatting · Dedicated company index"
      showcaseModes={SIGNUP_SHOWCASE_MODES}
      showcaseTabListLabel="Workspace onboarding preview steps"
      showcaseLayoutNamespace="onboarding-showcase"
      footerPrompt={
        <p className={styles.signupPromptRow}>
          Wrong account?
          <Link href="/login?switch=1" className={styles.signupLink}>
            Switch account
          </Link>
        </p>
      }
    >
      {pending.length > 0 ? (
        <div className={styles.authForm} aria-label="Pending invitations">
          {pending.map((invite) => (
            <button
              key={invite.id}
              type="button"
              className={styles.googleBtn}
              disabled={accept.isPending}
              onClick={() => accept.mutate(invite.id)}
            >
              <span>
                Join <strong>{invite.workspace.name}</strong> as {invite.role}
              </span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          ))}
        </div>
      ) : null}

      <motion.form
        className={styles.authForm}
        onSubmit={handleSubmit}
        noValidate
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.48, delay: 0.16, ease: EXPO_EASE }}
      >
        <div className={styles.twoColFieldRow}>
          <div className={styles.inputGroup}>
            <label htmlFor="onboarding-name" className={styles.srOnly}>
              Your name
            </label>
            <input
              id="onboarding-name"
              type="text"
              autoComplete="name"
              placeholder="Your name"
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className={styles.textInput}
            />
          </div>
          <div className={styles.inputGroup}>
            <label htmlFor="onboarding-company" className={styles.srOnly}>
              Company name
            </label>
            <input
              id="onboarding-company"
              type="text"
              autoComplete="organization"
              placeholder="Company name"
              value={companyName}
              onChange={(e) => {
                setCompanyName(e.target.value);
                setNotice(null);
              }}
              className={styles.textInput}
            />
          </div>
        </div>

        <AnimatePresence initial={false}>
          {slug ? (
            <motion.div
              key="onboarding-slug"
              initial={{ opacity: 0, y: -6, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -6, scale: 0.98 }}
              transition={{ duration: 0.22, ease: EXPO_EASE }}
              className={styles.slugPreviewChip}
            >
              <span className={styles.slugUrlText}>
                proxipilot.com/w/<strong>{slug}</strong>
              </span>
              <span className={styles.slugReadyBadge}>
                <span className={styles.slugDot} aria-hidden="true" />
                <span>Isolated</span>
              </span>
            </motion.div>
          ) : null}
        </AnimatePresence>

        <AnimatePresence mode="wait">
          {shownNotice ? (
            <motion.div
              key={shownNotice.text}
              role="status"
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              className={`${styles.statusNoticeBox} ${shownNotice.tone === "error" ? styles.statusNoticeError : styles.statusNoticeInfo}`}
            >
              {shownNotice.tone === "error" ? (
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              ) : (
                <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              )}
              <span>{shownNotice.text}</span>
            </motion.div>
          ) : null}
        </AnimatePresence>

        <button
          type="submit"
          className={styles.signInPrimaryBtn}
          disabled={create.isPending || create.isSuccess || autoRunning}
          aria-busy={create.isPending || autoRunning}
        >
          <span>{create.isPending || create.isSuccess || autoRunning ? "Creating workspace…" : "Create workspace"}</span>
          <ArrowRight size={15} aria-hidden="true" />
        </button>
      </motion.form>
    </AuthSplitShell>
  );
}
