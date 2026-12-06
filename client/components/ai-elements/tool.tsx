"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { CheckCircle2, ChevronDown, Loader2, Wrench } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { cn } from "cn";
import { ShimmerText } from "./shimmer";

export interface AgentToolCallItem {
  id: string;
  toolName: string;
  status: "completed" | "running" | "requires-approval";
  inputSummary: string;
  outputSummary: string;
}

interface ToolCallCardProps {
  tool: AgentToolCallItem;
  className?: string;
}

export function ToolCallCard({ tool, className }: ToolCallCardProps) {
  const [open, setOpen] = React.useState(false);
  const isRunning = tool.status === "running";

  return (
    <div
      data-slot="ai-tool"
      className={cn(
        "w-full max-w-[600px] overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] shadow-[var(--shadow-xs)]",
        className
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3.5 py-2 text-left text-xs transition-colors hover:bg-[var(--surface-sheet-muted)]"
      >
        <span className="inline-flex min-w-0 items-center gap-2">
          <Wrench
            size={13}
            className="shrink-0 text-[var(--selected-violet-accent)]"
            aria-hidden="true"
          />
          {isRunning ? (
            <ShimmerText className="truncate font-mono text-[11px]">
              {tool.toolName}
            </ShimmerText>
          ) : (
            <code className="truncate font-mono text-[11px] font-semibold text-[var(--text-primary)]">
              {tool.toolName}
            </code>
          )}
        </span>

        <span className="inline-flex shrink-0 items-center gap-2">
          {isRunning ? (
            <Badge
              variant="secondary"
              className="border border-[var(--selected-violet-border)] bg-[var(--selected-violet-bg)] text-[10px] font-semibold text-[var(--selected-violet-fg)]"
            >
              <Loader2 size={10} className="animate-spin" aria-hidden="true" />
              <span>Running</span>
            </Badge>
          ) : (
            <Badge
              variant="secondary"
              className="border border-[var(--quote-approved-border)] bg-[var(--quote-approved-bg)] text-[10px] font-semibold text-[var(--quote-approved-fg)]"
            >
              <CheckCircle2 size={10} aria-hidden="true" />
              <span>
                {tool.status === "requires-approval"
                  ? "Policy Check"
                  : "Completed"}
              </span>
            </Badge>
          )}
          <ChevronDown
            size={13}
            aria-hidden="true"
            className={cn(
              "text-[var(--text-tertiary)] transition-transform duration-200",
              open && "rotate-180"
            )}
          />
        </span>
      </button>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "auto" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.2 }}
            className="overflow-hidden border-t border-[var(--border-subtle)] bg-[var(--surface-sheet-muted)] px-3.5 py-2.5 text-[11px]"
          >
            <div className="mb-1.5 font-mono text-[var(--text-tertiary)]">
              <strong className="text-[var(--text-secondary)]">Input:</strong>{" "}
              {tool.inputSummary}
            </div>
            <div className="font-mono text-[var(--text-primary)]">
              <strong className="text-[var(--selected-violet-fg)]">
                Output:
              </strong>{" "}
              {isRunning ? "Streaming tool result…" : tool.outputSummary}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
