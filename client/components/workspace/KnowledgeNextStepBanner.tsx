"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  CheckCircle2,
  Loader2,
  Sparkles,
} from "lucide-react";
import type { KnowledgeOverviewResponse } from "@/lib/knowledge/contracts";
import type {
  KnowledgeCategoryMeta,
  KnowledgeCategorySlug,
} from "./workspace-data";

interface CategoryTheme {
  accentFrom: string;
  accentTo: string;
  glowRgba: string;
  secondaryGlowRgba: string;
  eyebrowClass: string;
  ctaClass: string;
  segmentActiveClass: string;
  microHint: string;
}

const CATEGORY_THEMES: Record<KnowledgeCategorySlug, CategoryTheme> = {
  "company-info": {
    accentFrom: "#4f46e5",
    accentTo: "#0ea5e9",
    glowRgba: "rgba(99, 102, 241, 0.16)",
    secondaryGlowRgba: "rgba(14, 165, 233, 0.12)",
    eyebrowClass:
      "bg-indigo-500/12 text-indigo-700 ring-indigo-500/20 dark:bg-indigo-400/15 dark:text-indigo-300 dark:ring-indigo-400/25",
    ctaClass:
      "bg-indigo-600 text-white hover:bg-indigo-700 shadow-indigo-500/25 dark:bg-indigo-500 dark:hover:bg-indigo-600",
    segmentActiveClass: "bg-indigo-500 ring-2 ring-indigo-500/30",
    microHint: "Identity, hours & contact details",
  },
  "products-services": {
    accentFrom: "#7c3aed",
    accentTo: "#ec4899",
    glowRgba: "rgba(139, 92, 246, 0.16)",
    secondaryGlowRgba: "rgba(236, 72, 153, 0.12)",
    eyebrowClass:
      "bg-violet-500/12 text-violet-700 ring-violet-500/20 dark:bg-violet-400/15 dark:text-violet-300 dark:ring-violet-400/25",
    ctaClass:
      "bg-violet-600 text-white hover:bg-violet-700 shadow-violet-500/25 dark:bg-violet-500 dark:hover:bg-violet-600",
    segmentActiveClass: "bg-violet-500 ring-2 ring-violet-500/30",
    microHint: "Catalog items, rates & availability",
  },
  "policies-sla": {
    accentFrom: "#059669",
    accentTo: "#06b6d4",
    glowRgba: "rgba(16, 185, 129, 0.16)",
    secondaryGlowRgba: "rgba(6, 182, 212, 0.11)",
    eyebrowClass:
      "bg-emerald-500/12 text-emerald-700 ring-emerald-500/20 dark:bg-emerald-400/15 dark:text-emerald-300 dark:ring-emerald-400/25",
    ctaClass:
      "bg-emerald-600 text-white hover:bg-emerald-700 shadow-emerald-500/25 dark:bg-emerald-500 dark:hover:bg-emerald-600",
    segmentActiveClass: "bg-emerald-500 ring-2 ring-emerald-500/30",
    microHint: "Delivery, returns, warranty & SLA",
  },
  "faqs-playbooks": {
    accentFrom: "#0284c7",
    accentTo: "#6366f1",
    glowRgba: "rgba(14, 165, 233, 0.16)",
    secondaryGlowRgba: "rgba(99, 102, 241, 0.12)",
    eyebrowClass:
      "bg-sky-500/12 text-sky-700 ring-sky-500/20 dark:bg-sky-400/15 dark:text-sky-300 dark:ring-sky-400/25",
    ctaClass:
      "bg-sky-600 text-white hover:bg-sky-700 shadow-sky-500/25 dark:bg-sky-500 dark:hover:bg-sky-600",
    segmentActiveClass: "bg-sky-500 ring-2 ring-sky-500/30",
    microHint: "Common buyer questions & guides",
  },
  "coupons-offers": {
    accentFrom: "#d97706",
    accentTo: "#f43f5e",
    glowRgba: "rgba(245, 158, 11, 0.16)",
    secondaryGlowRgba: "rgba(244, 63, 94, 0.11)",
    eyebrowClass:
      "bg-amber-500/14 text-amber-800 ring-amber-500/25 dark:bg-amber-400/15 dark:text-amber-300 dark:ring-amber-400/25",
    ctaClass:
      "bg-amber-600 text-white hover:bg-amber-700 shadow-amber-500/25 dark:bg-amber-500 dark:hover:bg-amber-600",
    segmentActiveClass: "bg-amber-500 ring-2 ring-amber-500/30",
    microHint: "Promos, bulk tiers & validity",
  },
  "brand-collateral": {
    accentFrom: "#e11d48",
    accentTo: "#8b5cf6",
    glowRgba: "rgba(244, 63, 94, 0.15)",
    secondaryGlowRgba: "rgba(139, 92, 246, 0.12)",
    eyebrowClass:
      "bg-rose-500/12 text-rose-700 ring-rose-500/20 dark:bg-rose-400/15 dark:text-rose-300 dark:ring-rose-400/25",
    ctaClass:
      "bg-rose-600 text-white hover:bg-rose-700 shadow-rose-500/25 dark:bg-rose-500 dark:hover:bg-rose-600",
    segmentActiveClass: "bg-rose-500 ring-2 ring-rose-500/30",
    microHint: "Tone, brochures & quote templates",
  },
};

function NextStepIllustration({
  slug,
  allDone,
  accentFrom,
  accentTo,
}: {
  slug: KnowledgeCategorySlug;
  allDone: boolean;
  accentFrom: string;
  accentTo: string;
}) {
  const gradId = `nsb-grad-${slug}`;
  const orbId = `nsb-orb-${slug}`;

  return (
    <svg
      viewBox="0 0 280 154"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      className="h-auto w-full max-w-[260px] select-none drop-shadow-[0_10px_22px_rgba(15,23,42,0.06)] dark:drop-shadow-[0_12px_28px_rgba(0,0,0,0.35)]"
    >
      <defs>
        <linearGradient id={gradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={allDone ? "#10b981" : accentFrom} />
          <stop offset="100%" stopColor={allDone ? "#0ea5e9" : accentTo} />
        </linearGradient>
        <radialGradient id={orbId} cx="50%" cy="50%" r="50%">
          <stop
            offset="0%"
            stopColor={allDone ? "#10b981" : accentFrom}
            stopOpacity="0.28"
          />
          <stop
            offset="65%"
            stopColor={allDone ? "#0ea5e9" : accentTo}
            stopOpacity="0.1"
          />
          <stop offset="100%" stopColor={accentTo} stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Soft ambient aura & subtle dot constellation */}
      <ellipse cx="144" cy="78" rx="116" ry="64" fill={`url(#${orbId})`} />
      <g fill="currentColor" className="text-slate-400/40 dark:text-slate-500/35">
        <circle cx="24" cy="36" r="2" />
        <circle cx="38" cy="24" r="1.5" />
        <circle cx="256" cy="34" r="2.2" />
        <circle cx="264" cy="96" r="1.8" />
        <circle cx="28" cy="118" r="2.2" />
      </g>

      {/* Curved dotted motion paths */}
      <path
        d="M44 58 C68 32, 92 42, 108 50"
        stroke={allDone ? "#10b981" : accentFrom}
        strokeWidth="1.5"
        strokeDasharray="3.5 3.5"
        strokeOpacity="0.45"
        strokeLinecap="round"
      />
      <path
        d="M196 106 C214 118, 232 108, 246 88"
        stroke={allDone ? "#0ea5e9" : accentTo}
        strokeWidth="1.5"
        strokeDasharray="3.5 3.5"
        strokeOpacity="0.45"
        strokeLinecap="round"
      />

      {/* Back tilted ghost card */}
      <rect
        x="48"
        y="22"
        width="138"
        height="96"
        rx="16"
        transform="rotate(-5 48 22)"
        className="fill-white/70 stroke-slate-200/90 dark:fill-slate-900/60 dark:stroke-slate-700/70"
        strokeWidth="1.2"
      />

      {/* Main elevated hero card */}
      <rect
        x="72"
        y="26"
        width="146"
        height="102"
        rx="18"
        className="fill-white stroke-slate-200/90 dark:fill-slate-900 dark:stroke-slate-700/80"
        strokeWidth="1.3"
      />
      {/* Top accent shimmer bar inside main card */}
      <rect
        x="86"
        y="38"
        width="118"
        height="3.5"
        rx="1.75"
        fill={`url(#${gradId})`}
        fillOpacity="0.3"
      />

      {/* Category-specific minimalist emblem inside main card */}
      <rect
        x="86"
        y="50"
        width="36"
        height="36"
        rx="11"
        fill={`url(#${gradId})`}
      />
      {allDone ? (
        <path
          d="M97.5 68.5 L102 73 L111 63.5"
          stroke="#ffffff"
          strokeWidth="2.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : slug === "company-info" ? (
        <g stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="96" y="59" width="16" height="18" rx="2.5" />
          <path d="M101 64 H103 M105 64 H107 M101 68.5 H103 M105 68.5 H107 M102.5 77 V73 H105.5 V77" />
        </g>
      ) : slug === "products-services" ? (
        <g stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M104 58 L113 63 V73 L104 78 L95 73 V63 Z" />
          <path d="M95 63 L104 68 L113 63 M104 68 V78" />
        </g>
      ) : slug === "policies-sla" ? (
        <g stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M104 58 L112 61.5 V68 C112 73 108.5 76.5 104 78 C99.5 76.5 96 73 96 68 V61.5 Z" />
          <path d="M100.5 68 L103 70.5 L107.8 65.5" />
        </g>
      ) : slug === "faqs-playbooks" ? (
        <g stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M96 62 A4 4 0 0 1 100 58 H108 A4 4 0 0 1 112 62 V69 A4 4 0 0 1 108 73 H103 L98 77 V73 A4 4 0 0 1 96 69 Z" />
          <path d="M101 64.5 H107 M101 68 H105" />
        </g>
      ) : slug === "coupons-offers" ? (
        <g stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="100" cy="64" r="2" />
          <circle cx="108" cy="72" r="2" />
          <path d="M108.5 63.5 L99.5 72.5" />
        </g>
      ) : (
        <g stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <circle cx="104" cy="68" r="8" />
          <circle cx="101.5" cy="65.5" r="1.2" fill="#ffffff" />
          <circle cx="106.5" cy="65.5" r="1.2" fill="#ffffff" />
          <circle cx="104" cy="71" r="1.2" fill="#ffffff" />
        </g>
      )}

      {/* Minimalist skeleton bars representing structured rows */}
      <rect
        x="132"
        y="54"
        width="68"
        height="7.5"
        rx="3.75"
        className="fill-slate-800/80 dark:fill-slate-100/85"
      />
      <rect
        x="132"
        y="67"
        width="48"
        height="5.5"
        rx="2.75"
        className="fill-slate-400/50 dark:fill-slate-500/60"
      />
      <rect
        x="132"
        y="78"
        width="56"
        height="5.5"
        rx="2.75"
        fill={`url(#${gradId})`}
        fillOpacity="0.35"
      />

      {/* Bottom mini signal bars inside main card */}
      <rect
        x="86"
        y="99"
        width="34"
        height="15"
        rx="7.5"
        fill={allDone ? "#10b981" : accentFrom}
        fillOpacity="0.14"
      />
      <circle cx="95" cy="106.5" r="3" fill={allDone ? "#10b981" : accentFrom} />
      <rect
        x="102"
        y="104.5"
        width="12"
        height="4"
        rx="2"
        fill={allDone ? "#10b981" : accentFrom}
        fillOpacity="0.65"
      />
      <rect
        x="128"
        y="102"
        width="20"
        height="9"
        rx="4.5"
        className="fill-slate-100 dark:fill-slate-800"
      />
      <rect
        x="154"
        y="102"
        width="26"
        height="9"
        rx="4.5"
        className="fill-slate-100 dark:fill-slate-800"
      />
      <rect
        x="186"
        y="102"
        width="18"
        height="9"
        rx="4.5"
        fill={allDone ? "#0ea5e9" : accentTo}
        fillOpacity="0.22"
      />

      {/* Top-right floating AI spark badge */}
      <g>
        <rect
          x="196"
          y="14"
          width="54"
          height="30"
          rx="12"
          className="fill-white stroke-slate-200/90 dark:fill-slate-900 dark:stroke-slate-700/80"
          strokeWidth="1.2"
        />
        <circle cx="211" cy="29" r="7.5" fill={`url(#${gradId})`} fillOpacity="0.18" />
        <path
          d="M211 23.5 L212.5 27.5 L216.5 29 L212.5 30.5 L211 34.5 L209.5 30.5 L205.5 29 L209.5 27.5 Z"
          fill={`url(#${gradId})`}
        />
        <rect
          x="223"
          y="26.5"
          width="18"
          height="5"
          rx="2.5"
          className="fill-slate-700/75 dark:fill-slate-200/80"
        />
      </g>

      {/* Bottom-left floating check pill */}
      <g>
        <rect
          x="26"
          y="96"
          width="66"
          height="30"
          rx="12"
          className="fill-white stroke-slate-200/90 dark:fill-slate-900 dark:stroke-slate-700/80"
          strokeWidth="1.2"
        />
        <circle cx="41" cy="111" r="7" fill="#10b981" fillOpacity="0.16" />
        <path
          d="M38 111 L40.2 113.2 L44.4 108.8"
          stroke="#10b981"
          strokeWidth="1.8"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
        <rect
          x="53"
          y="108.5"
          width="28"
          height="5"
          rx="2.5"
          className="fill-slate-700/75 dark:fill-slate-200/80"
        />
      </g>
    </svg>
  );
}

export interface KnowledgeNextStepBannerProps {
  overview: KnowledgeOverviewResponse | undefined;
  orderedCategories: readonly KnowledgeCategoryMeta[];
  profile: {
    catalogLabel: string;
    catalogHint: string;
  };
  baseKnowledgePath: string;
  canAdd: boolean;
}

export function KnowledgeNextStepBanner({
  overview,
  orderedCategories,
  profile,
  baseKnowledgePath,
  canAdd,
}: KnowledgeNextStepBannerProps) {
  const categoryMap = React.useMemo(() => {
    const map = new Map<
      string,
      KnowledgeOverviewResponse["categories"][number]
    >();
    if (!overview) return map;
    for (const c of overview.categories) map.set(c.slug, c);
    return map;
  }, [overview]);

  const totalCategories = orderedCategories.length;
  const completedSlugs = React.useMemo(() => {
    const set = new Set<string>();
    for (const cat of orderedCategories) {
      const sum = categoryMap.get(cat.slug);
      if (sum && (sum.publishedSourceCount ?? sum.sourceCount) > 0) {
        set.add(cat.slug);
      }
    }
    return set;
  }, [orderedCategories, categoryMap]);

  const completedCount = completedSlugs.size;
  const nextCategory =
    orderedCategories.find((cat) => !completedSlugs.has(cat.slug)) ?? null;
  const allDone = totalCategories > 0 && nextCategory === null;

  const activeSlug: KnowledgeCategorySlug =
    nextCategory?.slug ?? "products-services";
  const theme = CATEGORY_THEMES[activeSlug];

  const isCatalog = nextCategory?.slug === "products-services";
  const nextLabel = nextCategory
    ? isCatalog
      ? profile.catalogLabel
      : nextCategory.label
    : "All Categories Ready";

  const headline = !nextCategory
    ? "Knowledge Base Complete"
    : nextCategory.manualOnly
      ? `Set up ${nextLabel}`
      : `Add ${nextLabel}`;

  const microHint = !nextCategory
    ? "Every category is live for AI replies"
    : isCatalog
      ? profile.catalogHint
      : theme.microHint;

  const publishedRecords = overview?.counts?.publishedRecords ?? 0;
  const indexingSources = overview?.counts?.indexingSources ?? 0;
  const pendingReview = overview?.totalPendingReview ?? 0;

  const ctaHref = !nextCategory
    ? `${baseKnowledgePath}/products-services`
    : `${baseKnowledgePath}/${nextCategory.slug}/upload`;
  const ctaLabel = !nextCategory
    ? `Browse ${profile.catalogLabel}`
    : nextCategory.manualOnly
      ? `Set Up ${nextLabel}`
      : `Upload ${nextLabel}`;

  return (
    <section
      aria-label="Recommended next knowledge upload"
      className="relative overflow-hidden rounded-2xl border border-border bg-card shadow-xs transition-shadow hover:shadow-sm"
      style={{
        backgroundImage: allDone
          ? "radial-gradient(circle at 88% 22%, rgba(16, 185, 129, 0.14), transparent 48%), radial-gradient(circle at 12% 95%, rgba(14, 165, 233, 0.08), transparent 44%)"
          : `radial-gradient(circle at 88% 22%, ${theme.glowRgba}, transparent 50%), radial-gradient(circle at 10% 95%, ${theme.secondaryGlowRgba}, transparent 45%)`,
      }}
    >
      <div className="grid items-center gap-4 px-4 py-4 sm:grid-cols-[minmax(0,1.25fr)_minmax(185px,0.75fr)] sm:px-5 sm:py-4.5">
        {/* Left: Low-typography Recommendation + Status */}
        <div className="min-w-0 space-y-3">
          {/* Compact Status & Recommendation Eyebrow */}
          <div className="flex flex-wrap items-center gap-2">
            <span
              className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ring-1 ${
                allDone
                  ? "bg-emerald-500/12 text-emerald-700 ring-emerald-500/25 dark:bg-emerald-400/15 dark:text-emerald-300"
                  : theme.eyebrowClass
              }`}
            >
              {allDone ? (
                <CheckCircle2 className="h-3 w-3" />
              ) : (
                <Sparkles className="h-3 w-3" />
              )}
              <span>
                {!nextCategory
                  ? "All Active"
                  : nextCategory.required
                    ? "Recommended Next"
                    : "Suggested Next"}
              </span>
            </span>

            <span className="inline-flex items-center gap-1.5 rounded-full border border-border/80 bg-background/75 px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground backdrop-blur-xs tabular-nums">
              <span
                className={`h-1.5 w-1.5 rounded-full ${
                  completedCount > 0 ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
              {completedCount} / {totalCategories} ready
            </span>

            {indexingSources > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/10 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:text-indigo-300">
                <Loader2 className="h-3 w-3 animate-spin" />
                Syncing AI
              </span>
            ) : pendingReview > 0 ? (
              <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                {pendingReview} needs check
              </span>
            ) : publishedRecords > 0 ? (
              <span className="inline-flex items-center rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 tabular-nums dark:text-emerald-300">
                {publishedRecords.toLocaleString()} items live
              </span>
            ) : null}
          </div>

          {/* Crisp Low-Typography Headline & Micro-caption */}
          <div className="space-y-1">
            <h2 className="text-lg font-bold tracking-tight text-foreground sm:text-xl">
              {headline}
            </h2>
            <p className="truncate text-xs text-muted-foreground sm:text-[13px]">
              {microHint}
            </p>
          </div>

          {/* Minimal Segmented Progress Rail */}
          <div
            className="flex max-w-xs items-center gap-1.5"
            aria-label={`${completedCount} of ${totalCategories} categories completed`}
          >
            {orderedCategories.map((cat) => {
              const isDone = completedSlugs.has(cat.slug);
              const isNext = nextCategory?.slug === cat.slug;
              const catLabel =
                cat.slug === "products-services"
                  ? profile.catalogLabel
                  : cat.label;
              return (
                <span
                  key={cat.slug}
                  title={`${catLabel}: ${isDone ? "Ready" : isNext ? "Next up" : "Pending"}`}
                  className={`h-1.5 flex-1 rounded-full transition-all ${
                    isDone
                      ? "bg-emerald-500"
                      : isNext
                        ? theme.segmentActiveClass
                        : "bg-slate-200/90 dark:bg-slate-800"
                  }`}
                />
              );
            })}
          </div>

          {/* Clean Action Row */}
          {canAdd || allDone ? (
            <div className="flex flex-wrap items-center gap-2.5 pt-0.5">
              <Link
                href={ctaHref}
                className={`inline-flex min-h-[38px] items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold shadow-sm transition-all hover:-translate-y-px active:translate-y-0 ${
                  allDone
                    ? "bg-slate-900 text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-white"
                    : theme.ctaClass
                }`}
              >
                <span>{ctaLabel}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>

              {!allDone && nextCategory && (
                <Link
                  href={`${baseKnowledgePath}/${nextCategory.slug}`}
                  className="inline-flex min-h-[38px] items-center rounded-xl border border-border/90 bg-background/80 px-3.5 py-2 text-xs font-medium text-foreground/85 backdrop-blur-xs transition-colors hover:bg-muted/60 hover:text-foreground"
                >
                  View Category
                </Link>
              )}
            </div>
          ) : null}
        </div>

        {/* Right: Modern Layered Category Illustration */}
        <div className="hidden items-center justify-center sm:flex">
          <NextStepIllustration
            slug={activeSlug}
            allDone={allDone}
            accentFrom={theme.accentFrom}
            accentTo={theme.accentTo}
          />
        </div>
      </div>
    </section>
  );
}
