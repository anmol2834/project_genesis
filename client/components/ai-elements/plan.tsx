"use client";

import * as React from "react";
import { Check, CircleDot, ListChecks } from "lucide-react";
import { cn } from "cn";

export interface PlanTaskItem {
  id: string;
  title: string;
  done: boolean;
}

interface PlanProps {
  title: string;
  subtitle?: string;
  items: readonly PlanTaskItem[];
  className?: string;
}

export function Plan({ title, subtitle, items, className }: PlanProps) {
  const completedCount = items.filter((item) => item.done).length;

  return (
    <div
      data-slot="ai-plan"
      className={cn(
        "w-full max-w-[600px] rounded-xl border border-[var(--border-subtle)] bg-[var(--surface-card)] p-3.5 shadow-[var(--shadow-xs)]",
        className
      )}
    >
      <div className="mb-2.5 flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-2 text-xs font-semibold text-[var(--text-primary)]">
          <ListChecks
            size={14}
            className="text-[var(--selected-violet-accent)]"
            aria-hidden="true"
          />
          <span>{title}</span>
        </span>
        <span className="rounded-full bg-[var(--surface-sheet-muted)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--text-secondary)]">
          {completedCount}/{items.length} done
        </span>
      </div>

      {subtitle ? (
        <p className="mb-2.5 text-[11px] text-[var(--text-tertiary)]">
          {subtitle}
        </p>
      ) : null}

      <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
        {items.map((item) => (
          <li
            key={item.id}
            className="flex items-center gap-2 rounded-lg bg-[var(--surface-sheet-muted)] px-2.5 py-1.5 text-xs"
          >
            {item.done ? (
              <span className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-[var(--quote-approved-bg)] text-[var(--quote-approved-fg)]">
                <Check size={10} strokeWidth={2.5} aria-hidden="true" />
              </span>
            ) : (
              <CircleDot
                size={14}
                className="shrink-0 text-[var(--decision-amber-accent)]"
                aria-hidden="true"
              />
            )}
            <span
              className={cn(
                item.done
                  ? "text-[var(--text-primary)]"
                  : "font-medium text-[var(--text-secondary)]"
              )}
            >
              {item.title}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
