"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BookOpenCheck,
  Layers,
  Menu,
  PanelLeft,
  Plus,
  SlidersHorizontal,
  Sparkles,
  UploadCloud,
} from "lucide-react";
import type { KnowledgeCategorySlug } from "./workspace-data";

const CATEGORY_ICON_TONE: Record<KnowledgeCategorySlug, string> = {
  "company-info":
    "bg-indigo-500/12 text-indigo-600 ring-1 ring-indigo-500/20 dark:bg-indigo-500/15 dark:text-indigo-400",
  "products-services":
    "bg-violet-500/12 text-violet-600 ring-1 ring-violet-500/20 dark:bg-violet-500/15 dark:text-violet-400",
  "policies-sla":
    "bg-emerald-500/12 text-emerald-600 ring-1 ring-emerald-500/20 dark:bg-emerald-500/15 dark:text-emerald-400",
  "coupons-offers":
    "bg-amber-500/12 text-amber-600 ring-1 ring-amber-500/20 dark:bg-amber-500/15 dark:text-amber-400",
  "faqs-playbooks":
    "bg-sky-500/12 text-sky-600 ring-1 ring-sky-500/20 dark:bg-sky-500/15 dark:text-sky-400",
  "brand-collateral":
    "bg-rose-500/12 text-rose-600 ring-1 ring-rose-500/20 dark:bg-rose-500/15 dark:text-rose-400",
};
import { useKnowledgeContext } from "@/lib/knowledge/KnowledgeProvider";
import { useKnowledgeOverview } from "@/lib/knowledge/hooks";
import { KNOWLEDGE_CATEGORIES } from "./workspace-data";
import { useWorkspaceShell } from "./WorkspaceShellContext";
import { useBusinessType } from "./WorkspaceAccessContext";
import { BusinessTypePrompt } from "./BusinessTypeCard";
import { KnowledgeNextStepBanner } from "./KnowledgeNextStepBanner";
import { CategoryIconBadge } from "./KnowledgeIllustrations";
import { WorkspaceRestrictedCard } from "./WorkspaceRestrictedCard";
import styles from "./KnowledgeCenter.module.scss";

export function KnowledgeCenterView() {
  const {
    rawSlug,
    companyName,
    sidebarCollapsed,
    setSidebarCollapsed,
    setMobileSidebarOpen,
    setMobileInspectorOpen,
  } = useWorkspaceShell();
  const { permissions } = useKnowledgeContext();
  const { data: overview } = useKnowledgeOverview({ enabled: permissions.canManage });
  const { profile, businessType } = useBusinessType();

  // Required first, then what matters most for how this company sells, then the rest.
  const orderedCategories = React.useMemo(() => {
    const rank = (slug: string, required?: boolean) => {
      if (required) return 0;
      const i = profile.suggestedCategories.indexOf(slug);
      return i === -1 ? 100 : 1 + i;
    };
    return [...KNOWLEDGE_CATEGORIES].sort((a, b) => rank(a.slug, a.required) - rank(b.slug, b.required));
  }, [profile]);
  const recommended = React.useMemo(
    () => new Set(businessType ? profile.suggestedCategories.slice(0, 2) : []),
    [businessType, profile],
  );

  const baseKnowledgePath = `/w/${encodeURIComponent(rawSlug)}/knowledge`;

  const categoryMap = React.useMemo(() => {
    const map = new Map<
      string,
      NonNullable<typeof overview>["categories"][number]
    >();
    if (!overview) return map;
    for (const c of overview.categories) map.set(c.slug, c);
    return map;
  }, [overview]);

  const nextActionCategory = !overview?.companyInfoCompleted
    ? "company-info"
    : "products-services";

  if (!permissions.canManage) {
    return (
      <div className={styles.knowledgeStage}>
        <div className={styles.knowledgeFrame}>
          <WorkspaceRestrictedCard
            title="Knowledge & Catalog is locked"
            description="Only Owners and Admins can view, upload, edit, or manage company knowledge sources and product/service catalogs. Your AI Chat remains fully powered by verified workspace knowledge."
            secondaryHref={`/w/${encodeURIComponent(rawSlug)}/settings/security`}
            secondaryLabel="Security & 2FA"
          />
        </div>
      </div>
    );
  }

  return (
    <div className={styles.knowledgeStage}>
      <div className={styles.knowledgeFrame}>
        <header className={styles.utilityTopBar}>
          <div className={styles.utilityLeftCluster}>
            {sidebarCollapsed && (
              <button
                type="button"
                onClick={() => setSidebarCollapsed(false)}
                aria-label="Open workspace navigation"
                className={styles.desktopReopenBtn}
              >
                <PanelLeft className="h-4 w-4" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setMobileSidebarOpen(true)}
              aria-label="Open menu"
              className={styles.drawerTriggerMobile}
            >
              <Menu className="h-4 w-4" />
            </button>
            <div className="flex min-w-0 items-center gap-2.5">
              <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 ring-1 ring-indigo-500/20 sm:flex dark:bg-indigo-500/15 dark:text-indigo-400">
                <BookOpenCheck className="h-4.5 w-4.5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h1 className="truncate text-sm font-semibold tracking-tight text-foreground sm:text-base">
                  Knowledge &amp; Catalog
                </h1>
                <p className="truncate text-[11px] text-muted-foreground sm:text-xs">
                  {companyName} · {businessType ? `${profile.label} · ` : ""}Profile, {profile.itemNounPlural}, policies &amp; tax rules
                </p>
              </div>
            </div>
          </div>

          <div className={styles.utilityRightCluster}>
            <Link
              href={`${baseKnowledgePath}/${nextActionCategory}/upload`}
              className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-600"
            >
              <Plus className="h-3.5 w-3.5" />
              <span>Add Knowledge</span>
            </Link>
            <button
              type="button"
              onClick={() => setMobileInspectorOpen(true)}
              className={styles.inspectorTriggerMobile}
              aria-label="Open workspace panel"
            >
              <SlidersHorizontal className="h-4 w-4" />
            </button>
          </div>
        </header>

        <div className={styles.knowledgeScroller}>
          <div className="flex w-full min-w-0 flex-col gap-3">
          <BusinessTypePrompt />

          <KnowledgeNextStepBanner
            overview={overview}
            orderedCategories={orderedCategories}
            profile={profile}
            baseKnowledgePath={baseKnowledgePath}
            canAdd={permissions.canEditDrafts}
          />

          {/* Files that still need a person: a blocking problem, or publishing by an owner/admin.
              Column mapping itself is automatic and never listed here. */}
          {overview && overview.reviewQueue.length > 0 && (
            <section
              aria-label="Files needing attention"
              className="overflow-hidden rounded-2xl border border-amber-300/70 bg-amber-50/70 shadow-xs dark:border-amber-800/60 dark:bg-amber-950/25"
            >
              <div className="flex items-center justify-between border-b border-amber-200/80 px-3.5 py-2.5 dark:border-amber-800/50">
                <h2 className="text-[11px] font-semibold tracking-wide text-amber-900 uppercase dark:text-amber-200">
                  Files Needing Attention ({overview.reviewQueue.length})
                </h2>
              </div>
              <div className="space-y-2 p-3">
                {overview.reviewQueue.map((item) => (
                  <div
                    key={item.importId}
                    className="flex flex-col gap-2 rounded-xl border border-amber-200/80 bg-card p-3 sm:flex-row sm:items-center sm:justify-between dark:border-amber-800/60"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-xs font-semibold text-foreground">
                        {item.sourceName}
                      </p>
                      <p className="text-[11px] text-muted-foreground">
                        {item.issueCount > 0
                          ? `${item.headline} · ${item.issueCount} ${item.issueCount === 1 ? "issue" : "issues"} to fix`
                          : item.headline}
                      </p>
                    </div>
                    <Link
                      href={`${baseKnowledgePath}/imports/${encodeURIComponent(
                        item.importId
                      )}`}
                      className="inline-flex min-h-[32px] shrink-0 items-center gap-1 rounded-lg bg-amber-900 px-3 py-1 text-xs font-medium text-white hover:bg-amber-800 dark:bg-amber-400 dark:text-slate-950"
                    >
                      {item.issueCount > 0 ? "Review" : "Publish"}
                      <ArrowRight className="h-3.5 w-3.5" />
                    </Link>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* All Knowledge Categories Grid */}
          <section
            aria-label="Knowledge categories"
            className="min-w-0 overflow-hidden rounded-2xl border border-border bg-card shadow-xs"
          >
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/75 bg-gradient-to-r from-indigo-500/[0.04] via-card to-card px-3.5 py-2.5 dark:from-indigo-500/[0.08]">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-indigo-600/10 text-indigo-600 ring-1 ring-indigo-500/20 dark:bg-indigo-500/15 dark:text-indigo-400">
                  <Layers className="h-4 w-4" aria-hidden="true" />
                </span>
                <div className="min-w-0">
                  <h2 className="text-sm font-semibold tracking-tight text-foreground">
                    Knowledge Categories
                  </h2>
                  <p className="text-[11px] text-muted-foreground">
                    Choose a category to browse entries or upload documents.
                  </p>
                </div>
              </div>
              <span className="inline-flex items-center rounded-full border border-border bg-muted/40 px-2.5 py-0.5 text-[11px] font-semibold text-muted-foreground tabular-nums">
                {overview?.totalSources ?? 0} total{" "}
                {(overview?.totalSources ?? 0) === 1 ? "source" : "sources"}
              </span>
            </div>

            <div className="grid gap-2.5 p-3 sm:grid-cols-2 sm:p-3.5">
              {orderedCategories.map((cat) => {
                const summary = categoryMap.get(cat.slug);
                const count = summary?.sourceCount ?? 0;
                const isCatalog = cat.slug === "products-services";
                const label = isCatalog ? profile.catalogLabel : cat.label;
                const description = isCatalog ? profile.catalogDescription : cat.description;

                return (
                  <article
                    key={cat.slug}
                    className="group flex flex-col justify-between gap-3 rounded-xl border border-[var(--border-default)] bg-slate-50/75 p-3.5 transition-all hover:border-indigo-400/70 hover:bg-card hover:shadow-sm dark:bg-[var(--surface-sheet-muted)] dark:hover:border-indigo-400/65 dark:hover:bg-[var(--surface-tile)]"
                  >
                    <div className="flex min-w-0 items-start gap-3">
                      <span
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${CATEGORY_ICON_TONE[cat.slug]}`}
                      >
                        <CategoryIconBadge slug={cat.slug} size={17} />
                      </span>
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <h3 className="text-xs font-semibold text-foreground sm:text-sm">
                            {label}
                          </h3>
                          {cat.required && (
                            <span className="rounded-full bg-sky-500/12 px-2 py-0.5 text-[10px] font-semibold text-sky-700 dark:text-sky-300">
                              Required
                            </span>
                          )}
                          {recommended.has(cat.slug) && (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-violet-500/12 px-2 py-0.5 text-[10px] font-semibold text-violet-700 dark:text-violet-300">
                              <Sparkles className="h-2.5 w-2.5" />
                              Recommended
                            </span>
                          )}
                          {cat.manualOnly && (
                            <span className="rounded-full border border-border bg-card px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                              Manual Entry
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] leading-relaxed text-muted-foreground sm:text-xs">
                          {description}
                        </p>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/75 pt-2.5">
                      <div className="flex items-center gap-2 text-xs">
                        <span className="inline-flex items-center gap-1.5 font-medium text-foreground tabular-nums">
                          <span
                            className={`h-1.5 w-1.5 rounded-full ${
                              count > 0 ? "bg-emerald-500" : "bg-muted-foreground/40"
                            }`}
                          />
                          {count} {count === 1 ? "item" : "items"}
                        </span>
                        {summary && summary.pendingReviewCount > 0 && (
                          <span className="rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                            {summary.pendingReviewCount} pending
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-1.5">
                        <Link
                          href={`${baseKnowledgePath}/${cat.slug}/upload`}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-tile)] px-2.5 py-1 text-xs font-medium text-foreground shadow-2xs transition-colors hover:border-indigo-400/60 hover:text-indigo-600 dark:hover:text-indigo-300"
                        >
                          <UploadCloud className="h-3.5 w-3.5" />
                          <span>{cat.manualOnly ? "Edit" : "Add"}</span>
                        </Link>
                        <Link
                          href={`${baseKnowledgePath}/${cat.slug}`}
                          className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-indigo-600/10 px-2.5 py-1 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-600 hover:text-white dark:bg-indigo-500/15 dark:text-indigo-300 dark:hover:bg-indigo-500 dark:hover:text-white"
                        >
                          <span>Open</span>
                          <ArrowRight className="h-3.5 w-3.5" />
                        </Link>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
          </div>
        </div>
      </div>
    </div>
  );
}
