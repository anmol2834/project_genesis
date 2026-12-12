"use client";

import * as React from "react";
import { AlertTriangle } from "lucide-react";
import type {
  CommercialFreshnessState,
  CommercialValueState,
  ImportLifecycleState,
  TaxClassificationState,
  VisibilityScope,
} from "@/lib/knowledge/contracts";

export function ImportLifecycleBadge({ state }: { state: ImportLifecycleState }) {
  const map: Record<
    ImportLifecycleState,
    { label: string; className: string }
  > = {
    selected_locally: {
      label: "Staged Locally",
      className:
        "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800/80 dark:text-slate-200 dark:border-slate-700",
    },
    uploading: {
      label: "Uploading",
      className:
        "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
    },
    uploaded: {
      label: "Ready",
      className:
        "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
    },
    processing: {
      label: "Processing",
      className:
        "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
    },
    needs_review: {
      label: "Needs Mapping",
      className:
        "bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700",
    },
    published: {
      label: "Published",
      className:
        "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
    },
    failed: {
      label: "Failed",
      className:
        "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800",
    },
    version_conflict: {
      label: "Version Conflict",
      className:
        "bg-rose-50 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800",
    },
  };
  const cfg = map[state];
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-medium whitespace-nowrap ${cfg.className}`}
    >
      {cfg.label}
    </span>
  );
}

export function FreshnessBadge({
  state,
}: {
  state: CommercialFreshnessState;
}) {
  if (state !== "stale") return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
      <AlertTriangle className="h-3 w-3" />
      Stale Rate Card
    </span>
  );
}

export function VisibilityBadge({ scope }: { scope: VisibilityScope }) {
  if (scope === "internal_only") {
    return (
      <span className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-300">
        Internal Only
      </span>
    );
  }
  if (scope === "buyer_facing") {
    return (
      <span className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:border-sky-800 dark:bg-sky-950/50 dark:text-sky-300">
        Buyer Facing
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
      Public Catalog
    </span>
  );
}

export function CommercialValueCell({
  value,
}: {
  value: CommercialValueState;
}) {
  if (value.kind === "unknown") {
    return (
      <span className="inline-flex items-center rounded-md border border-amber-200 bg-amber-50/80 px-2 py-0.5 text-xs font-medium text-amber-800 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300">
        Not priced (Blank)
      </span>
    );
  }
  if (value.kind === "zero") {
    return (
      <span className="inline-flex items-center rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs font-semibold text-sky-800 tabular-nums dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-200">
        {value.formatted} (Included / ₹0)
      </span>
    );
  }
  return (
    <span className="text-sm font-semibold text-slate-900 tabular-nums dark:text-slate-100">
      {value.formatted}
    </span>
  );
}

export function TaxStateBadge({ state }: { state: TaxClassificationState }) {
  if (state.kind === "taxable_rate") {
    return (
      <span className="inline-flex items-center rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 tabular-nums dark:border-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
        Taxable · {state.ratePct}% GST
      </span>
    );
  }
  if (state.kind === "zero_rated") {
    return (
      <span className="inline-flex items-center rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-700 dark:border-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
        0% Zero-Rated
      </span>
    );
  }
  if (state.kind === "exempt") {
    return (
      <span className="inline-flex items-center rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[11px] font-medium text-indigo-700 dark:border-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
        GST Exempt
      </span>
    );
  }
  return (
    <span className="inline-flex items-center rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-700 dark:bg-amber-950/60 dark:text-amber-300">
      Unassigned Tax
    </span>
  );
}
