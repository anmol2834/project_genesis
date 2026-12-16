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
import { BusinessTypePicker } from "./BusinessTypePicker";
import {
  acceptInvitation,
  ApiClientError,
  buildLoginUrl,
  createWorkspace,
  fetchMyInvitations,
  type BusinessType,
  type SessionUser,
} from "@/lib/api/client";
import { isBusinessType } from "@/lib/business-type";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import { clearOnboardingAttempt, onboardingAttemptKey } from "./workspace-setup";
import styles from "./AuthLayout.module.scss";

const EXPO_EASE = [0.16, 1, 0.3, 1] as const;

type FieldError = "name" | "company" | "businessType" | null;

/**
 * "Create your workspace": the second half of sign-up. Collects only what the
 * workspace needs: the person's name, the organization's name and whether it
 * sells products, services or both. Pending invitations are offered first.
 */
export function OnboardingClientView({ user }: { user: SessionUser }) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const searchParams = useSearchParams();
  const [companyName, setCompanyName] = React.useState(searchParams.get("company") ?? "");
  const [fullName, setFullName] = React.useState(searchParams.get("name") ?? user.displayName ?? "");
  const initialType = searchParams.get("type");
  const [businessType, setBusinessType] = React.useState<BusinessType | null>(
    isBusinessType(initialType) ? initialType : null,
  );
  const [fieldError, setFieldError] = React.useState<FieldError>(null);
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
    mutationFn: (type: BusinessType) =>
      createWorkspace({
        name: companyName.trim(),
        idempotencyKey: onboardingAttemptKey(),
        businessType: type,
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
    onSuccess: ({ workspace }) => {
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.myWorkspaces(user.id) });
      void queryClient.invalidateQueries({ queryKey: workspaceQueryKeys.myInvitations(user.id) });
      router.replace(`/w/${workspace.slug}`);
    },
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

  const fail = (field: Exclude<FieldError, null>, text: string) => {
    setFieldError(field);
    setNotice({ tone: "error", text });
    const target =
      field === "businessType"
        ? document.querySelector<HTMLInputElement>('input[name="business-type"]')
        : document.getElementById(field === "name" ? "onboarding-name" : "onboarding-company");
    target?.focus();
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (fullName.trim().length < 1) return fail("name", "Please enter your name.");
    if (companyName.trim().length < 2) return fail("company", "Please enter your company or team name.");
    if (!businessType) return fail("businessType", "Choose whether your company is product-based or service-based.");
    setFieldError(null);
    create.mutate(businessType);
  };

  const slug = toWorkspaceSlug(companyName);
  const pending = invitations.data ?? [];
  const working = create.isPending || create.isSuccess;

  return (
    <AuthSplitShell
      sectionAriaLabel="Set up your organization"
      heading={pending.length > 0 ? "Join or create a workspace" : "Create your workspace"}
      subheading={`Signed in as ${user.email ?? "your account"}. Three quick details and you're in.`}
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
              maxLength={120}
              aria-invalid={fieldError === "name" || undefined}
              onChange={(e) => {
                setFullName(e.target.value);
                setFieldError(null);
                setNotice(null);
              }}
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
              maxLength={80}
              aria-invalid={fieldError === "company" || undefined}
              onChange={(e) => {
                setCompanyName(e.target.value);
                setFieldError(null);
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

        <BusinessTypePicker
          value={businessType}
          invalid={fieldError === "businessType"}
          disabled={working}
          onChange={(type) => {
            setBusinessType(type);
            setFieldError(null);
            setNotice(null);
          }}
        />

        <AnimatePresence mode="wait">
          {notice ? (
            <motion.div
              key={notice.text}
              role="status"
              initial={{ opacity: 0, y: -6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              className={`${styles.statusNoticeBox} ${notice.tone === "error" ? styles.statusNoticeError : styles.statusNoticeInfo}`}
            >
              {notice.tone === "error" ? (
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              ) : (
                <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              )}
              <span>{notice.text}</span>
            </motion.div>
          ) : null}
        </AnimatePresence>

        <button type="submit" className={styles.signInPrimaryBtn} disabled={working} aria-busy={create.isPending}>
          <span>{working ? "Creating workspace…" : "Create workspace"}</span>
          <ArrowRight size={15} aria-hidden="true" />
        </button>
      </motion.form>
    </AuthSplitShell>
  );
}
