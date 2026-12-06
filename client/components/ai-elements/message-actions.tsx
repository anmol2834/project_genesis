"use client";

import * as React from "react";
import { motion } from "motion/react";
import {
  BookmarkPlus,
  Check,
  Copy,
  RefreshCw,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { cn } from "cn";

interface MessageActionsProps {
  onCopy: () => void;
  onRegenerate: () => void;
  onSaveCheckpoint: () => void;
  feedback?: "up" | "down" | null;
  onFeedback: (vote: "up" | "down") => void;
  className?: string;
}

export function MessageActions({
  onCopy,
  onRegenerate,
  onSaveCheckpoint,
  feedback,
  onFeedback,
  className,
}: MessageActionsProps) {
  const [copied, setCopied] = React.useState(false);

  const handleCopyClick = () => {
    onCopy();
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div
      data-slot="ai-message-actions"
      className={cn(
        "inline-flex flex-wrap items-center gap-1 pt-0.5",
        className
      )}
    >
      <motion.button
        type="button"
        whileTap={{ scale: 0.92 }}
        onClick={handleCopyClick}
        aria-label="Copy response"
        title="Copy response"
        className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)]"
      >
        {copied ? (
          <>
            <Check size={12} className="text-emerald-600" aria-hidden="true" />
            <span>Copied</span>
          </>
        ) : (
          <>
            <Copy size={12} aria-hidden="true" />
            <span>Copy</span>
          </>
        )}
      </motion.button>

      <motion.button
        type="button"
        whileTap={{ scale: 0.92 }}
        onClick={onRegenerate}
        aria-label="Regenerate reply"
        title="Regenerate reply"
        className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)]"
      >
        <RefreshCw size={12} aria-hidden="true" />
        <span>Retry</span>
      </motion.button>

      <motion.button
        type="button"
        whileTap={{ scale: 0.92 }}
        onClick={onSaveCheckpoint}
        aria-label="Save checkpoint"
        title="Save conversation checkpoint"
        className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[11px] font-medium text-[var(--text-tertiary)] transition-colors hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)]"
      >
        <BookmarkPlus size={12} aria-hidden="true" />
        <span>Checkpoint</span>
      </motion.button>

      <motion.button
        type="button"
        whileTap={{ scale: 0.9 }}
        onClick={() => onFeedback("up")}
        aria-label="Mark helpful"
        aria-pressed={feedback === "up"}
        className={cn(
          "inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors",
          feedback === "up"
            ? "bg-[var(--quote-approved-bg)] text-[var(--quote-approved-fg)]"
            : "text-[var(--text-tertiary)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)]"
        )}
      >
        <ThumbsUp size={12} aria-hidden="true" />
      </motion.button>

      <motion.button
        type="button"
        whileTap={{ scale: 0.9 }}
        onClick={() => onFeedback("down")}
        aria-label="Mark unhelpful"
        aria-pressed={feedback === "down"}
        className={cn(
          "inline-flex h-7 w-7 items-center justify-center rounded-lg transition-colors",
          feedback === "down"
            ? "bg-[var(--quote-conflict-bg)] text-[var(--quote-conflict-fg)]"
            : "text-[var(--text-tertiary)] hover:bg-[var(--surface-card)] hover:text-[var(--text-primary)]"
        )}
      >
        <ThumbsDown size={12} aria-hidden="true" />
      </motion.button>
    </div>
  );
}
