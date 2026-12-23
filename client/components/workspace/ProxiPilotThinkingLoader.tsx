"use client";

import * as React from "react";
import { ChevronDown, ChevronRight, Square } from "lucide-react";

export interface ProxiPilotThinkingLoaderProps {
  /** Truthful current stage label (e.g. "Analyzing", "Reading RFQ", "Checking prices", "Preparing PDF") */
  label?: string;
  /** Optional concise completed public steps shown when expanded */
  completedSteps?: readonly string[];
  /** Optional secondary sub-caption (used only for explicit compact step transitions) */
  sublabel?: string;
  /** Optional Stop callback while turn cancellation is possible */
  onCancel?: () => void;
  /** "full" renders minimal inline assistant progress; "compact" renders a tighter inline row */
  variant?: "full" | "compact";
  /** Retained for backwards-compatible callers; intentionally ignored (never fabricates fake stages) */
  rotateHints?: boolean;
}

/**
 * Minimal, restrained live progress indicator (Section 8):
 *  - Small 7px pulsing accent dot (~1s soft pulse)
 *  - Muted shimmer stage label (1.6s highlight sweep) driven ONLY by real stage names
 *  - Working Stop control when cancellation is available
 *  - Optional expandable chevron for concise completed public steps
 *  - Respects prefers-reduced-motion & W3C ARIA polite status region
 */
export function ProxiPilotThinkingLoader({
  label,
  completedSteps,
  sublabel,
  onCancel,
  variant = "full",
}: ProxiPilotThinkingLoaderProps) {
  const [expanded, setExpanded] = React.useState(false);
  const activeLabel = (label || "Analyzing").replace(/…$/, "");
  const hasSteps = Boolean(completedSteps && completedSteps.length > 0);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      data-testid="proxipilot-thinking-loader"
      className={
        variant === "compact"
          ? "flex items-center gap-2.5 py-1 text-xs transition-opacity duration-150"
          : "flex flex-col gap-1.5 py-1.5 transition-opacity duration-150"
      }
    >
      <div className="flex items-center gap-2.5">
        <span className="pp-dot-pulse shrink-0" aria-hidden="true" />
        <span className="pp-shimmer-text text-[13px] font-medium tracking-tight">
          {activeLabel}
        </span>

        {hasSteps ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-tertiary)] hover:bg-[var(--surface-sheet-muted)] hover:text-[var(--text-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60"
          >
            {expanded ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
            <span>{completedSteps!.length} step{completedSteps!.length === 1 ? "" : "s"}</span>
          </button>
        ) : null}

        {onCancel ? (
          <button
            type="button"
            onClick={onCancel}
            data-testid="stop-turn-btn"
            className="ml-auto inline-flex items-center gap-1 rounded-lg border border-[var(--border-default)] bg-[var(--surface-card)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition-colors hover:border-red-300 hover:text-red-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 dark:hover:border-red-800 dark:hover:text-red-400"
          >
            <Square size={10} className="fill-current" aria-hidden="true" />
            <span>Stop</span>
          </button>
        ) : null}
      </div>

      {sublabel ? (
        <div className="pl-4 text-[11px] text-[var(--text-tertiary)]">{sublabel}</div>
      ) : null}

      {expanded && hasSteps ? (
        <ul className="m-0 list-none space-y-1 pl-4 text-[11.5px] text-[var(--text-tertiary)]">
          {completedSteps!.map((step, idx) => (
            <li key={`${idx}-${step}`} className="flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500/70" aria-hidden="true" />
              <span>{step}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
