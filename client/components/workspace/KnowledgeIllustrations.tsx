"use client";

import * as React from "react";
import {
  BadgePercent,
  BookOpenCheck,
  Building2,
  Database,
  HelpCircle,
  PackageCheck,
  Palette,
  ReceiptIndianRupee,
  ShieldCheck,
} from "lucide-react";
import type { KnowledgeCategorySlug } from "./workspace-data";

export function KnowledgeHeroIllustration() {
  return (
    <svg
      viewBox="0 0 320 210"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      style={{ width: "100%", height: "auto", maxWidth: "290px" }}
    >
      <defs>
        <linearGradient id="kgOrbGlow" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#6366f1" stopOpacity="0.24" />
          <stop offset="55%" stopColor="#ec4899" stopOpacity="0.18" />
          <stop offset="100%" stopColor="#f59e0b" stopOpacity="0.14" />
        </linearGradient>
        <linearGradient id="kgPrimaryGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#6366f1" />
          <stop offset="100%" stopColor="#a855f7" />
        </linearGradient>
        <linearGradient id="kgWarmGrad" x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor="#f97316" />
          <stop offset="100%" stopColor="#ec4899" />
        </linearGradient>
      </defs>

      {/* Ambient radial halo */}
      <ellipse cx="164" cy="108" rx="134" ry="86" fill="url(#kgOrbGlow)" />

      {/* Dashed vector neural links */}
      <path
        d="M72 68 C115 44, 150 96, 174 88"
        stroke="#8b5cf6"
        strokeWidth="1.5"
        strokeDasharray="4 4"
        strokeOpacity="0.55"
      />
      <path
        d="M242 54 C218 76, 194 74, 174 88"
        stroke="#ec4899"
        strokeWidth="1.5"
        strokeDasharray="4 4"
        strokeOpacity="0.55"
      />
      <path
        d="M174 128 C196 154, 224 152, 248 136"
        stroke="#10b981"
        strokeWidth="1.5"
        strokeDasharray="4 4"
        strokeOpacity="0.6"
      />

      {/* Back stacked spreadsheet sheet */}
      <rect
        x="48"
        y="36"
        width="148"
        height="110"
        rx="16"
        fill="var(--surface-card, #ffffff)"
        stroke="var(--border-default, rgba(15,23,42,0.12))"
        strokeWidth="1.2"
      />
      <rect x="64" y="52" width="54" height="8" rx="4" fill="#6366f1" fillOpacity="0.25" />
      <rect x="64" y="68" width="114" height="10" rx="4" fill="var(--surface-sheet-muted, #f1f5f9)" />
      <rect x="64" y="84" width="92" height="10" rx="4" fill="var(--surface-sheet-muted, #f1f5f9)" />
      <rect x="64" y="100" width="106" height="10" rx="4" fill="var(--surface-sheet-muted, #f1f5f9)" />
      <rect x="64" y="118" width="44" height="14" rx="7" fill="#10b981" fillOpacity="0.18" />
      <circle cx="75" cy="125" r="3" fill="#10b981" />

      {/* Center elevated AI Knowledge Card */}
      <rect
        x="104"
        y="62"
        width="136"
        height="108"
        rx="18"
        fill="var(--surface-card, #ffffff)"
        stroke="url(#kgPrimaryGrad)"
        strokeWidth="1.6"
      />
      <rect x="120" y="78" width="32" height="32" rx="10" fill="url(#kgPrimaryGrad)" />
      {/* Spark icon inside orb */}
      <path
        d="M136 85 L138.4 91.6 L145 94 L138.4 96.4 L136 103 L133.6 96.4 L127 94 L133.6 91.6 Z"
        fill="#ffffff"
      />
      <rect x="160" y="82" width="64" height="8" rx="4" fill="var(--text-primary, #0f172a)" fillOpacity="0.82" />
      <rect x="160" y="96" width="46" height="6" rx="3" fill="var(--text-tertiary, #64748b)" fillOpacity="0.45" />

      {/* Mini bar spectrum */}
      <rect x="120" y="124" width="18" height="28" rx="5" fill="#6366f1" fillOpacity="0.22" />
      <rect x="144" y="116" width="18" height="36" rx="5" fill="#8b5cf6" fillOpacity="0.45" />
      <rect x="168" y="128" width="18" height="24" rx="5" fill="#ec4899" fillOpacity="0.45" />
      <rect x="192" y="110" width="18" height="42" rx="5" fill="url(#kgPrimaryGrad)" />

      {/* Top-right floating Coupon & Offer Pill */}
      <rect
        x="198"
        y="24"
        width="98"
        height="46"
        rx="14"
        fill="var(--surface-card, #ffffff)"
        stroke="var(--border-default, rgba(15,23,42,0.12))"
        strokeWidth="1.2"
      />
      <rect x="208" y="34" width="26" height="26" rx="8" fill="url(#kgWarmGrad)" />
      <circle cx="216" cy="42" r="2.2" fill="#ffffff" />
      <circle cx="226" cy="52" r="2.2" fill="#ffffff" />
      <path d="M225 41 L217 53" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" />
      <rect x="242" y="38" width="42" height="7" rx="3.5" fill="var(--text-primary, #0f172a)" fillOpacity="0.8" />
      <rect x="242" y="49" width="30" height="5" rx="2.5" fill="#f97316" fillOpacity="0.7" />

      {/* Bottom-right floating Policy Shield Card */}
      <rect
        x="208"
        y="128"
        width="88"
        height="52"
        rx="14"
        fill="var(--surface-card, #ffffff)"
        stroke="var(--border-default, rgba(15,23,42,0.12))"
        strokeWidth="1.2"
      />
      <circle cx="228" cy="154" r="12" fill="#0ea5e9" fillOpacity="0.18" />
      <path
        d="M228 147 L234 149.8 V154.2 C234 157.8 231.4 160.8 228 161.8 C224.6 160.8 222 157.8 222 154.2 V149.8 L228 147 Z"
        fill="#0ea5e9"
      />
      <rect x="246" y="146" width="38" height="7" rx="3.5" fill="var(--text-primary, #0f172a)" fillOpacity="0.8" />
      <rect x="246" y="157" width="28" height="5" rx="2.5" fill="#10b981" fillOpacity="0.75" />

      {/* Floating decorative vector dots */}
      <circle cx="38" cy="144" r="5" fill="#6366f1" fillOpacity="0.45" />
      <circle cx="96" cy="24" r="4" fill="#ec4899" fillOpacity="0.55" />
      <circle cx="292" cy="96" r="4.5" fill="#10b981" fillOpacity="0.55" />
    </svg>
  );
}

export function EmptyCategoryIllustration() {
  return (
    <svg
      viewBox="0 0 180 120"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
      style={{ width: "160px", height: "auto" }}
    >
      <ellipse cx="90" cy="64" rx="70" ry="44" fill="#6366f1" fillOpacity="0.09" />
      <rect
        x="42"
        y="24"
        width="96"
        height="72"
        rx="14"
        fill="var(--surface-card, #ffffff)"
        stroke="var(--border-default, rgba(15,23,42,0.14))"
        strokeWidth="1.4"
        strokeDasharray="5 4"
      />
      <circle cx="90" cy="54" r="14" fill="#6366f1" fillOpacity="0.16" />
      <path
        d="M90 48 V60 M84 54 H96"
        stroke="#6366f1"
        strokeWidth="2.2"
        strokeLinecap="round"
      />
      <rect x="62" y="75" width="56" height="6" rx="3" fill="var(--text-tertiary, #64748b)" fillOpacity="0.35" />
    </svg>
  );
}

export function CategoryIconBadge({
  slug,
  size = 16,
}: {
  slug: KnowledgeCategorySlug | "all";
  size?: number;
}) {
  switch (slug) {
    case "company-info":
      return <Building2 size={size} aria-hidden="true" />;
    case "products-services":
      return <PackageCheck size={size} aria-hidden="true" />;
    case "policies-sla":
      return <ShieldCheck size={size} aria-hidden="true" />;
    case "coupons-offers":
      return <BadgePercent size={size} aria-hidden="true" />;
    case "faqs-playbooks":
      return <HelpCircle size={size} aria-hidden="true" />;
    case "tax-billing":
      return <ReceiptIndianRupee size={size} aria-hidden="true" />;
    case "brand-collateral":
      return <Palette size={size} aria-hidden="true" />;
    case "custom-datasets":
      return <Database size={size} aria-hidden="true" />;
    default:
      return <BookOpenCheck size={size} aria-hidden="true" />;
  }
}
