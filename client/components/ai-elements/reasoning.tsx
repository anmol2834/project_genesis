"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { Brain, ChevronDown } from "lucide-react";
import { cn } from "cn";
import { ShimmerText } from "./shimmer";

interface ReasoningProps {
  durationLabel: string;
  summaryLines: readonly string[];
  isStreaming?: boolean;
  defaultOpen?: boolean;
  className?: string;
}

export function Reasoning({
  durationLabel,
  summaryLines,
  isStreaming = false,
  defaultOpen = false,
  className,
}: ReasoningProps) {
  const [userToggled, setUserToggled] = React.useState<boolean | null>(null);
  const open =
    userToggled !== null ? userToggled : isStreaming ? true : defaultOpen;

  return (
    <div
      data-slot="ai-reasoning"
      className={cn(
        "w-full max-w-[600px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card-subtle)] backdrop-blur-xs",
        className
      )}
    >
      <button
        type="button"
        onClick={() => setUserToggled(!open)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]"
      >
        <span className="inline-flex items-center gap-2">
          <Brain
            size={13}
            className={cn(
              "text-[var(--selected-violet-accent)]",
              isStreaming && "animate-pulse"
            )}
            aria-hidden="true"
          />
          {isStreaming ? (
            <ShimmerText>Thinking...</ShimmerText>
          ) : (
            <span>Thought for {durationLabel}</span>
          )}
        </span>
        <ChevronDown
          size={13}
          aria-hidden="true"
          className={cn(
            "transition-transform duration-200",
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
            transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
            className="overflow-hidden border-t border-[var(--border-subtle)]"
          >
            <ul className="m-0 flex list-none flex-col gap-1.5 px-3 py-2.5 text-xs leading-relaxed text-[var(--text-tertiary)]">
              {summaryLines.map((line, idx) => (
                <motion.li
                  key={idx}
                  initial={{ opacity: 0, x: -4 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={{ duration: 0.18, delay: idx * 0.06 }}
                  className="flex items-start gap-2"
                >
                  <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-[var(--selected-violet-accent)]" />
                  <span>{line}</span>
                </motion.li>
              ))}
            </ul>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
