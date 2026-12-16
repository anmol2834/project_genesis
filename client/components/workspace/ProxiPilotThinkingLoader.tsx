"use client";

import * as React from "react";
import Image from "next/image";

const DEFAULT_PHASES = [
  "Searching published company knowledge…",
  "Verifying prices, specs & terms…",
  "Formatting your response…",
];

export interface ProxiPilotThinkingLoaderProps {
  /** Primary contextual status label (e.g. "Applying Precision Ledger template…") */
  label?: string;
  /** Optional secondary sub-caption */
  sublabel?: string;
  /** "full" renders an assistant-style arrival card; "compact" renders a sleek inline bar */
  variant?: "full" | "compact";
  /** Rotate through default progress hints when no fixed sublabel is provided */
  rotateHints?: boolean;
}

/**
 * Modern, GPU-composited AI thinking & step-transition loader.
 * Uses pure CSS transform/opacity keyframes so it stays silky smooth even on 20 FPS devices.
 */
export function ProxiPilotThinkingLoader({
  label,
  sublabel,
  variant = "full",
  rotateHints = false,
}: ProxiPilotThinkingLoaderProps) {
  const [phaseIndex, setPhaseIndex] = React.useState(0);

  React.useEffect(() => {
    if (!rotateHints) return;
    const timer = window.setInterval(() => {
      setPhaseIndex((prev) => (prev + 1) % DEFAULT_PHASES.length);
    }, 2200);
    return () => window.clearInterval(timer);
  }, [rotateHints]);

  const activeLabel = label || DEFAULT_PHASES[phaseIndex];

  if (variant === "compact") {
    return (
      <div
        role="status"
        aria-live="polite"
        className="pp-loader-enter flex items-center gap-3 rounded-xl border border-indigo-200/80 bg-indigo-50/60 px-3.5 py-2.5 text-xs dark:border-indigo-500/30 dark:bg-indigo-950/30"
      >
        <div className="pp-wave-bars" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate font-semibold text-indigo-950 dark:text-indigo-100">
            {activeLabel}
          </div>
          {sublabel ? (
            <div className="truncate text-[11px] text-indigo-700/80 dark:text-indigo-300/80">
              {sublabel}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="proxipilot-thinking-loader"
      className="pp-loader-enter w-full overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--surface-card)]/95 p-4 shadow-[0_2px_12px_rgba(79,70,229,0.06)] backdrop-blur-sm"
    >
      <div className="flex items-center gap-3">
        {/* Glowing kinetic AI emblem */}
        <div className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500/15 via-violet-500/15 to-fuchsia-500/15 ring-1 ring-indigo-500/25">
          <span className="pp-orb-pulse absolute inset-0 rounded-xl bg-gradient-to-tr from-indigo-500/25 via-violet-500/20 to-sky-400/25" aria-hidden="true" />
          <Image
            src="/android-chrome-192x192.png"
            alt=""
            width={18}
            height={18}
            className="relative z-10 rounded-sm"
          />
        </div>

        {/* Status copy & kinetic wave */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-[12.5px] font-semibold tracking-tight text-[var(--text-primary)]">
              {activeLabel}
            </span>
          </div>
          <div className="mt-0.5 text-[11px] text-[var(--text-tertiary)]">
            {sublabel || "ProxiPilot is preparing your verified response"}
          </div>
        </div>

        <div className="pp-wave-bars shrink-0" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
        </div>
      </div>

      {/* Subtle staggered shimmer skeleton lines */}
      <div className="mt-3.5 space-y-2" aria-hidden="true">
        <div className="pp-skeleton-bar h-2.5 w-[86%] rounded-full" />
        <div className="pp-skeleton-bar h-2.5 w-[68%] rounded-full" style={{ animationDelay: "160ms" }} />
        <div className="pp-skeleton-bar h-2.5 w-[44%] rounded-full" style={{ animationDelay: "320ms" }} />
      </div>
    </div>
  );
}
