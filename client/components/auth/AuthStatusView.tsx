"use client";

import * as React from "react";
import Link from "next/link";
import { AlertCircle, CheckCircle2 } from "lucide-react";
import { AuthSplitShell } from "./AuthSplitShell";
import { LOGIN_SHOWCASE_MODES } from "./auth-data";
import styles from "./AuthLayout.module.scss";

export interface AuthStatusAction {
  label: string;
  href: string;
  primary?: boolean;
}

/** Full-page state (no access, auth unavailable…) in the existing auth layout. */
export function AuthStatusView({
  heading,
  message,
  tone = "error",
  actions,
  children,
}: {
  heading: string;
  message: string;
  tone?: "error" | "info";
  actions: AuthStatusAction[];
  children?: React.ReactNode;
}) {
  return (
    <AuthSplitShell
      sectionAriaLabel={heading}
      heading={heading}
      subheading={message}
      showcaseAriaLabel="proxipilot workspace preview"
      showcaseHeadline="Your central workspace for verified quotes & sales ops"
      showcasePillText="Isolated per company · Source-cited pricing"
      showcaseModes={LOGIN_SHOWCASE_MODES}
      showcaseTabListLabel="Workspace insight modes"
      showcaseLayoutNamespace="status-showcase"
      footerPrompt={null}
    >
      <div className={styles.authForm}>
        <div
          role={tone === "error" ? "alert" : "status"}
          className={`${styles.statusNoticeBox} ${tone === "error" ? styles.statusNoticeError : styles.statusNoticeInfo}`}
        >
          {tone === "error" ? (
            <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          ) : (
            <CheckCircle2 size={15} style={{ flexShrink: 0, marginTop: 1 }} aria-hidden="true" />
          )}
          <span>{message}</span>
        </div>
        {children}
        {actions.map((action) =>
          action.primary ? (
            <Link key={action.href} href={action.href} className={styles.signInPrimaryBtn}>
              <span>{action.label}</span>
            </Link>
          ) : (
            <Link key={action.href} href={action.href} className={styles.googleBtn}>
              <span>{action.label}</span>
            </Link>
          ),
        )}
      </div>
    </AuthSplitShell>
  );
}
