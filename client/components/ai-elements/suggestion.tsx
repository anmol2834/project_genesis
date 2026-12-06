"use client";

import * as React from "react";
import { motion } from "motion/react";
import { Sparkles } from "lucide-react";
import { cn } from "cn";

interface SuggestionsProps {
  items: readonly string[];
  onSelect: (suggestion: string) => void;
  className?: string;
}

export function Suggestions({ items, onSelect, className }: SuggestionsProps) {
  if (items.length === 0) return null;

  return (
    <div
      data-slot="ai-suggestions"
      className={cn("flex flex-wrap items-center gap-1.5", className)}
    >
      {items.map((text) => (
        <motion.button
          key={text}
          type="button"
          whileTap={{ scale: 0.96 }}
          onClick={() => onSelect(text)}
          className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--surface-card)] px-3 py-1 text-xs font-medium text-[var(--text-secondary)] shadow-[var(--shadow-xs)] transition-colors hover:border-[var(--selected-violet-border)] hover:bg-[var(--selected-violet-bg)] hover:text-[var(--selected-violet-fg)]"
        >
          <Sparkles size={11} aria-hidden="true" />
          <span>{text}</span>
        </motion.button>
      ))}
    </div>
  );
}
