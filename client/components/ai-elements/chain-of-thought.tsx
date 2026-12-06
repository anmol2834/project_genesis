"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { CheckCircle2, ChevronDown, CircleDashed, GitBranch, Loader2 } from "lucide-react";
import { cn } from "cn";

export interface TraceStepItem {
  id: string;
  label: string;
  detail: string;
  status: "complete" | "active" | "pending";
}

interface ChainOfThoughtProps {
  title?: string;
  steps: readonly TraceStepItem[];
  defaultOpen?: boolean;
  className?: string;
}

export function ChainOfThought({
  title = "Execution trace",
  steps,
  defaultOpen = true,
  className,
}: ChainOfThoughtProps) {
  const [open, setOpen] = React.useState(defaultOpen);

  return (
    <div
      data-slot="ai-chain-of-thought"
      className={cn(
        "w-full max-w-[600px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)]",
        className
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-semibold text-[var(--text-primary)]"
      >
        <span className="inline-flex items-center gap-2">
          <GitBranch
            size={13}
            className="text-[var(--selected-violet-accent)]"
            aria-hidden="true"
          />
          <span>{title}</span>
          <span className="rounded-full bg-[var(--surface-sheet-muted)] px-2 py-0.5 font-mono text-[10px] font-medium text-[var(--text-tertiary)]">
            {steps.length} steps
          </span>
        </span>
        <ChevronDown
          size={13}
          aria-hidden="true"
          className={cn(
            "text-[var(--text-tertiary)] transition-transform duration-200",
            open && "rotate-180"
          )}
        />
      </button>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden border-t border-[var(--border-subtle)]"
          >
            <div className="flex flex-col gap-2 px-3.5 py-2.5">
              {steps.map((step) => (
                <div
                  key={step.id}
                  className="flex items-start gap-2.5 text-xs"
                >
                  <span className="mt-0.5 shrink-0">
                    {step.status === "complete" ? (
                      <CheckCircle2
                        size={14}
                        className="text-emerald-600 dark:text-emerald-400"
                        aria-hidden="true"
                      />
                    ) : step.status === "active" ? (
                      <Loader2
                        size={14}
                        className="animate-spin text-[var(--selected-violet-accent)]"
                        aria-hidden="true"
                      />
                    ) : (
                      <CircleDashed
                        size={14}
                        className="text-[var(--text-muted)]"
                        aria-hidden="true"
                      />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-[var(--text-primary)]">
                      {step.label}
                    </div>
                    <div className="text-[11px] text-[var(--text-tertiary)]">
                      {step.detail}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
