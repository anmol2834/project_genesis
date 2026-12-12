"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, ArrowRight, CheckCircle2 } from "lucide-react";
import { AuthSplitShell } from "./AuthSplitShell";
import { LOGIN_SHOWCASE_MODES } from "./auth-data";
import { INVITATION_ERROR_MESSAGES } from "./auth-messages";
import {
  acceptInvitation,
  ApiClientError,
  fetchSessionStatus,
  logout,
  previewInvitation,
} from "@/lib/api/client";
import { workspaceQueryKeys } from "@/lib/query/query-client";
import styles from "./AuthLayout.module.scss";

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

function subscribeToHash(listener: () => void): () => void {
  window.addEventListener("hashchange", listener);
  return () => window.removeEventListener("hashchange", listener);
}

function readHashToken(): string | null {
  const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("token");
  return fromHash && TOKEN_RE.test(fromHash) ? fromHash : null;
}

/**
 * Invitation landing page. The token travels in the URL fragment (never sent
 * to servers or logs), is previewed read-only, and is consumed only when the
 * signed-in, verified recipient explicitly accepts.
 */
export function InviteClientView() {
  const router = useRouter();
  const queryClient = useQueryClient();
  // undefined on the server / first render; null when the fragment has no valid token.
  const token = React.useSyncExternalStore(subscribeToHash, readHashToken, () => undefined);

  const preview = useQuery({
    queryKey: ["invitation-preview", token],
    queryFn: () => previewInvitation(token!),
    enabled: Boolean(token),
    retry: false,
  });
  const session = useQuery({
    queryKey: workspaceQueryKeys.session(),
    queryFn: fetchSessionStatus,
    staleTime: 0,
  });

  const accept = useMutation({
    mutationFn: () => acceptInvitation({ token: token! }),
    onSuccess: ({ workspace }) => {
      void queryClient.invalidateQueries({ queryKey: ["u"] });
      router.replace(`/w/${workspace.slug}`);
    },
  });

  const returnTo = token ? `/invite#token=${token}` : "/invite";
  const loginHref = `/login?returnTo=${encodeURIComponent(returnTo)}`;
  const signupHref = `/signup?returnTo=${encodeURIComponent(returnTo)}`;

  const switchAccount = async () => {
    await logout().catch(() => undefined);
    queryClient.clear();
    // Full reload on purpose: drops every in-memory cache from the previous identity/access.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign(loginHref);
  };

  const errorCode =
    (accept.error instanceof ApiClientError && accept.error.code) ||
    (preview.error instanceof ApiClientError && preview.error.code) ||
    (token === null ? "invitation_invalid" : undefined) ||
    (preview.data && preview.data.status !== "pending" ? `invitation_${preview.data.status === "accepted" ? "used" : preview.data.status}` : undefined);

  const heading = preview.data?.workspace ? `Join ${preview.data.workspace.name}` : "Workspace invitation";
  const user = session.data?.authenticated ? session.data.user : null;

  return (
    <AuthSplitShell
      sectionAriaLabel="Accept workspace invitation"
      heading={heading}
      subheading={
        preview.data?.workspace
          ? `You've been invited to join as ${preview.data.role === "admin" ? "an admin" : "a member"}. The invitation was sent to ${preview.data.emailHint}.`
          : "Checking your invitation…"
      }
      showcaseAriaLabel="proxipilot workspace preview"
      showcaseHeadline="Your central workspace for verified quotes & sales ops"
      showcasePillText="Isolated per company · Source-cited pricing"
      showcaseModes={LOGIN_SHOWCASE_MODES}
      showcaseTabListLabel="Workspace insight modes"
      showcaseLayoutNamespace="invite-showcase"
      footerPrompt={null}
    >
      <div className={styles.authForm}>
        {errorCode ? (
          <div role="alert" className={`${styles.statusNoticeBox} ${styles.statusNoticeError}`}>
            <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
            <span>
              {INVITATION_ERROR_MESSAGES[errorCode] ??
                (accept.error ? "We couldn't accept the invitation. Please try again." : "This invitation can't be used.")}
            </span>
          </div>
        ) : null}

        {user && !errorCode && preview.data?.status === "pending" ? (
          <>
            <div role="status" className={`${styles.statusNoticeBox} ${styles.statusNoticeInfo}`}>
              <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
              <span>Signed in as {user.email}</span>
            </div>
            <button
              type="button"
              className={styles.signInPrimaryBtn}
              disabled={accept.isPending || accept.isSuccess}
              onClick={() => accept.mutate()}
            >
              <span>{accept.isPending || accept.isSuccess ? "Joining…" : "Accept invitation"}</span>
              <ArrowRight size={15} aria-hidden="true" />
            </button>
          </>
        ) : null}

        {!user && session.isSuccess && token && preview.data?.status === "pending" ? (
          <>
            <Link href={loginHref} className={styles.signInPrimaryBtn}>
              <span>Sign in to accept</span>
            </Link>
            <Link href={signupHref} className={styles.googleBtn}>
              <span>Create an account</span>
            </Link>
          </>
        ) : null}

        {user && (errorCode === "invitation_email_mismatch" || errorCode === "email_unverified") ? (
          <button type="button" className={styles.googleBtn} onClick={() => void switchAccount()}>
            <span>Sign in with a different account</span>
          </button>
        ) : null}

        {errorCode && errorCode !== "invitation_email_mismatch" ? (
          <Link href={user ? "/app" : "/login"} className={styles.googleBtn}>
            <span>{user ? "Go to my workspaces" : "Sign in"}</span>
          </Link>
        ) : null}
      </div>
    </AuthSplitShell>
  );
}
