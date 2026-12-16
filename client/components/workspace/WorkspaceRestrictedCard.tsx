"use client";

import Link from "next/link";
import { ArrowLeft, Lock, ShieldCheck, Sparkles } from "lucide-react";
import { useWorkspaceAccess } from "./WorkspaceAccessContext";

export interface WorkspaceRestrictedCardProps {
  title: string;
  description: string;
  requiredRoleLabel?: string;
  backHref?: string;
  backLabel?: string;
  secondaryHref?: string;
  secondaryLabel?: string;
  badgeText?: string;
}

/**
 * Unified access-locked state shown whenever a workspace Member opens an
 * Owner/Admin-only screen or settings tab (Knowledge, Integrations, Tax & GST,
 * Usage, Billing, or Organization Data Controls).
 */
export function WorkspaceRestrictedCard({
  title,
  description,
  requiredRoleLabel = "Owner or Admin",
  backHref,
  backLabel = "Back to AI Chat",
  secondaryHref,
  secondaryLabel,
  badgeText = "Restricted Access",
}: WorkspaceRestrictedCardProps) {
  const access = useWorkspaceAccess();
  const slug = access.workspace.slug;
  const resolvedBackHref = backHref ?? `/w/${encodeURIComponent(slug)}`;

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col items-center justify-center px-4 py-12">
      <div className="w-full overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className="h-1.5 w-full bg-gradient-to-r from-indigo-500 via-violet-500 to-amber-500" />
        <div className="flex flex-col items-center px-6 py-9 text-center sm:px-8">
          <div className="relative mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-indigo-500/25 bg-indigo-500/10 text-indigo-600 dark:border-indigo-400/30 dark:bg-indigo-500/15 dark:text-indigo-300">
            <Lock className="h-6 w-6" aria-hidden="true" />
            <span className="absolute -right-1 -top-1 flex h-5 w-5 items-center justify-center rounded-full border border-border bg-card text-amber-500 shadow-xs">
              <ShieldCheck className="h-3 w-3" aria-hidden="true" />
            </span>
          </div>

          <span className="mb-2 inline-flex items-center gap-1.5 rounded-full border border-border bg-muted/50 px-3 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
            <Lock className="h-3 w-3" aria-hidden="true" />
            {badgeText} · {requiredRoleLabel}
          </span>

          <h2 className="text-lg font-semibold tracking-tight text-foreground sm:text-xl">
            {title}
          </h2>
          <p className="mt-2 max-w-md text-sm leading-relaxed text-muted-foreground">
            {description}
          </p>

          <div className="mt-5 flex w-full max-w-md flex-col gap-2 rounded-xl border border-border/80 bg-muted/35 px-4 py-3 text-left text-xs text-muted-foreground">
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-foreground">Your current role</span>
              <span className="inline-flex items-center rounded-md border border-border bg-card px-2 py-0.5 font-semibold capitalize text-foreground">
                {access.membership.role}
              </span>
            </div>
            <p className="leading-relaxed">
              Your personal AI Chat, RFQ threads, Draft Quotes, Schedule, and individual{" "}
              <span className="font-medium text-foreground">Security &amp; Login</span> settings remain active.
            </p>
          </div>

          <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
            <Link
              href={resolvedBackHref}
              className="inline-flex items-center gap-2 rounded-xl bg-foreground px-4 py-2 text-xs font-semibold text-background transition hover:opacity-90"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              {backLabel}
            </Link>
            {secondaryHref && secondaryLabel ? (
              <Link
                href={secondaryHref}
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-4 py-2 text-xs font-semibold text-foreground transition hover:bg-muted/60"
              >
                <Sparkles className="h-3.5 w-3.5 text-indigo-500" aria-hidden="true" />
                {secondaryLabel}
              </Link>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
