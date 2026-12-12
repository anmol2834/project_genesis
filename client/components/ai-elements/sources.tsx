"use client";

import * as React from "react";
import { AnimatePresence, motion } from "motion/react";
import { BookOpen, ChevronDown, FileCheck2 } from "lucide-react";
import { cn } from "cn";

export interface SourceCitationRef {
  id: string;
  label: string;
  location: string;
  excerpt: string;
}

interface SourcesProps {
  sources: readonly SourceCitationRef[];
  onInspectSource?: (source: SourceCitationRef) => void;
  className?: string;
}

export function Sources({
  sources,
  onInspectSource,
  className,
}: SourcesProps) {
  const [open, setOpen] = React.useState(false);

  if (sources.length === 0) return null;

  return (
    <div
      data-slot="ai-sources"
      className={cn(
        "w-full max-w-[600px] rounded-xl border border-[var(--evidence-border)] bg-[var(--surface-card-subtle)]",
        className
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-xs font-medium text-[var(--evidence-fg)]"
      >
        <span className="inline-flex items-center gap-1.5">
          <BookOpen size={12} aria-hidden="true" />
          <span>Used {sources.length} cited workspace sources</span>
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
            transition={{ duration: 0.2 }}
            className="overflow-hidden border-t border-[var(--border-subtle)]"
          >
            <div className="flex flex-col gap-1.5 p-2.5">
              {sources.map((src, idx) => (
                <button
                  key={src.id}
                  type="button"
                  onClick={() => onInspectSource?.(src)}
                  className="flex flex-col gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--surface-card)] px-2.5 py-2 text-left transition-colors hover:border-[var(--selected-violet-border)]"
                >
                  <span className="inline-flex items-center gap-1.5 font-mono text-[11px] font-semibold text-[var(--text-primary)]">
                    <FileCheck2
                      size={11}
                      className="text-[var(--evidence-accent)]"
                      aria-hidden="true"
                    />
                    <span>
                      [{idx + 1}] {src.label} · {src.location}
                    </span>
                  </span>
                  <span className="text-[11px] text-[var(--text-secondary)]">
                    {src.excerpt}
                  </span>
                </button>
              ))}
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}

export function InlineCitationChip({
  index,
  source,
  onSelect,
}: {
  index: number;
  source: SourceCitationRef;
  onSelect?: (source: SourceCitationRef) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => onSelect?.(source)}
      title={`${source.label} (${source.location}): ${source.excerpt}`}
      className="inline-flex max-w-[210px] items-center gap-1 rounded-full border border-[var(--evidence-border)] bg-[var(--evidence-bg)] px-2.5 py-0.5 align-middle font-mono text-[10px] font-semibold text-[var(--evidence-fg)] transition-colors hover:border-[var(--selected-violet-border)]"
    >
      <span className="shrink-0">[{index}]</span>
      <span className="truncate">{source.label}</span>
    </button>
  );
}
