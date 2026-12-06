"use client";

import * as React from "react";
import { motion } from "motion/react";
import { Bookmark, CheckCircle2, RotateCcw, ShieldAlert, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "cn";

interface ConfirmationProps {
  title: string;
  description: string;
  status: "pending" | "approved" | "rejected";
  onApprove: () => void;
  onReject: () => void;
  className?: string;
}

export function Confirmation({
  title,
  description,
  status,
  onApprove,
  onReject,
  className,
}: ConfirmationProps) {
  return (
    <div
      data-slot="ai-confirmation"
      className={cn(
        "w-full max-w-[600px] rounded-xl border p-3.5 shadow-[var(--shadow-xs)] transition-colors",
        status === "approved"
          ? "border-[var(--quote-approved-border)] bg-[var(--quote-approved-bg)]"
          : status === "rejected"
            ? "border-[var(--quote-conflict-border)] bg-[var(--quote-conflict-bg)]"
            : "border-[var(--decision-amber-border)] bg-[var(--decision-amber-bg)]",
        className
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div className="flex items-start gap-2.5">
          {status === "approved" ? (
            <CheckCircle2
              size={16}
              className="mt-0.5 shrink-0 text-[var(--quote-approved-fg)]"
              aria-hidden="true"
            />
          ) : status === "rejected" ? (
            <XCircle
              size={16}
              className="mt-0.5 shrink-0 text-[var(--quote-conflict-fg)]"
              aria-hidden="true"
            />
          ) : (
            <ShieldAlert
              size={16}
              className="mt-0.5 shrink-0 text-[var(--decision-amber-fg)]"
              aria-hidden="true"
            />
          )}
          <div>
            <div className="text-xs font-semibold text-[var(--text-primary)]">
              {title}
            </div>
            <p className="mt-0.5 text-[11px] leading-relaxed text-[var(--text-secondary)]">
              {description}
            </p>
          </div>
        </div>
      </div>

      {status === "pending" ? (
        <div className="mt-3 flex items-center justify-end gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onReject}
            className="h-7 rounded-lg text-xs"
          >
            Hold Draft
          </Button>
          <Button
            type="button"
            size="sm"
            onClick={onApprove}
            className="h-7 rounded-lg bg-[var(--surface-pill-neutral)] text-xs text-[var(--surface-pill-neutral-fg)] hover:opacity-90"
          >
            Approve &amp; Issue
          </Button>
        </div>
      ) : null}
    </div>
  );
}

interface CheckpointProps {
  label: string;
  onRestore: () => void;
}

export function CheckpointBanner({ label, onRestore }: CheckpointProps) {
  return (
    <motion.div
      data-slot="ai-checkpoint"
      initial={{ opacity: 0, scale: 0.98 }}
      animate={{ opacity: 1, scale: 1 }}
      className="flex w-full max-w-[600px] items-center justify-between gap-2 rounded-full border border-dashed border-[var(--border-default)] bg-[var(--surface-card-subtle)] px-3 py-1 text-[11px] text-[var(--text-tertiary)]"
    >
      <span className="inline-flex items-center gap-1.5">
        <Bookmark
          size={11}
          className="text-[var(--selected-violet-accent)]"
          aria-hidden="true"
        />
        <span>Checkpoint saved · {label}</span>
      </span>
      <button
        type="button"
        onClick={onRestore}
        className="inline-flex items-center gap-1 font-medium text-[var(--selected-violet-fg)] hover:underline"
      >
        <RotateCcw size={10} aria-hidden="true" />
        <span>Restore</span>
      </button>
    </motion.div>
  );
}
